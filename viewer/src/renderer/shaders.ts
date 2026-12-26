export const FULLSCREEN_VERT = `#version 300 es
precision highp float;

const vec2 POS[3] = vec2[3](
  vec2(-1.0, -1.0),
  vec2( 3.0, -1.0),
  vec2(-1.0,  3.0)
);

out vec2 v_uv;

void main() {
  vec2 pos = POS[gl_VertexID];
  v_uv = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

/**
 * Pass 1: Analytical inverse Mollweide projection with real-time GPU
 * land topography hillshading, ocean bathymetry relief, depth/elevation
 * contour isolines, crisp coastlines, and anti-aliased graticules.
 *
 * earth-relief.png channel layout:
 *   R = Natural Earth GRAY_50M_SR_OB (ocean bottom bathymetry ~0.31-0.41, land relief ~0.40-0.84)
 *   G = Continuous land elevation heightmap (0.0 sea level -> 1.0 high peaks)
 *   B = Crisp land/sea mask (0.0 ocean -> 1.0 land)
 */
export const MAP_FRAG = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_reliefTex;
uniform sampler2D u_countryIdTex;
uniform bool u_hasCountryAlerts;
uniform vec4 u_alertOpacity[64]; // Four country IDs per vector, matching the R8 country map.
uniform sampler2D u_countryPaletteTex;
uniform float u_choroplethMix;
uniform sampler2D u_cityIpsTex;
uniform float u_cityIpsOpacity;
uniform sampler2D u_peeringCitiesTex;
uniform float u_backboneMix;
uniform vec2 u_resolution;
uniform vec2 u_camCenter;
uniform float u_camZoom;
uniform float u_mapScale;
uniform float u_yOffset;
uniform float u_reliefStrength;
uniform float u_contourStrength;
uniform vec3 u_sunDir;
uniform float u_solarEnabled;

const float PI = 3.14159265359;

// Screen UV -> Normalized Mollweide coordinates (mx in [-2, 2], my in [-1, 1])
vec2 screenToMollweide(vec2 uv) {
  float aspect = u_resolution.x / max(u_resolution.y, 1.0);
  // Fit 2:1 Mollweide ellipse comfortably into the viewport with balanced margins
  float halfH = 1.0 / u_mapScale;
  float halfW = halfH * aspect;
  // Vertical offset shifts globe upward in broadcast mode (u_yOffset = 0.13) or dead-center (u_yOffset = 0.0)
  vec2 centered = (uv - vec2(0.5, 0.5 + u_yOffset * 0.5)) * 2.0;
  vec2 world = vec2(centered.x * halfW, centered.y * halfH);
  return world / u_camZoom + u_camCenter;
}

float contourLine(float val, float stepInterval, float widthPx) {
  float scaled = val / stepInterval;
  float dist = abs(fract(scaled - 0.5) - 0.5);
  float fw = max(fwidth(scaled), 1e-4);
  return 1.0 - smoothstep(0.0, fw * widthPx, dist);
}

void main() {
  vec2 m = screenToMollweide(v_uv);
  float r2 = (m.x * m.x) * 0.25 + (m.y * m.y);

  // Subtle deep abyssal outer void with soft atmospheric horizon around ellipse
  vec3 voidCol = vec3(0.014, 0.024, 0.044);
  float outerDist = sqrt(max(r2, 1e-6)) - 1.0;
  float fwR = max(fwidth(r2), 0.002);

  if (r2 > 1.02) {
    float atm = exp(-outerDist * 14.0) * 0.13;
    float rimGlow = exp(-outerDist * 16.0) * 0.085;
    vec3 col = voidCol + vec3(0.09, 0.24, 0.42) * atm + vec3(0.16, 0.36, 0.58) * rimGlow;
    outColor = vec4(col, 1.0);
    return;
  }

  // Exact analytical inverse Mollweide
  float clampedY = clamp(m.y, -0.9999, 0.9999);
  float theta = asin(clampedY);
  float latRad = asin(clamp((2.0 * theta + sin(2.0 * theta)) / PI, -1.0, 1.0));
  float cosT = max(cos(theta), 1e-4);
  float lonRad = (PI * m.x) / (2.0 * cosT);

  vec2 equirectUv = vec2(
    clamp(lonRad / (2.0 * PI) + 0.5, 0.0, 1.0),
    clamp(0.5 - latRad / PI, 0.0, 1.0)
  );

  vec3 sampleCenter = texture(u_reliefTex, equirectUv).rgb;
  float reliefGray = sampleCenter.r;
  float landElev = sampleCenter.g;
  float landMask = sampleCenter.b;

  // Finite-difference texel taps for real-time directional hillshade on both sea floor & land
  vec2 texel = vec2(1.0 / 4096.0, 1.0 / 2048.0) * mix(1.2, 0.65, clamp((u_camZoom - 1.0) * 0.5, 0.0, 1.0));
  vec3 sL = texture(u_reliefTex, vec2(fract(equirectUv.x - texel.x), equirectUv.y)).rgb;
  vec3 sR = texture(u_reliefTex, vec2(fract(equirectUv.x + texel.x), equirectUv.y)).rgb;
  vec3 sU = texture(u_reliefTex, vec2(equirectUv.x, clamp(equirectUv.y - texel.y, 0.0, 1.0))).rgb;
  vec3 sD = texture(u_reliefTex, vec2(equirectUv.x, clamp(equirectUv.y + texel.y, 0.0, 1.0))).rgb;

  // NW directional sun vector (classic Swiss/cartographic illumination)
  vec3 lightDir = normalize(vec3(-0.62, 0.58, 0.53));

  // --- OCEAN BATHYMETRY ---
  // Measured Natural Earth ocean floor luminance: p1=0.314 (trenches), p50=0.345 (abyssal), p99=0.400 (shelf)
  float bathNorm = clamp((reliefGray - 0.302) / (0.412 - 0.302), 0.0, 1.0);
  float bDx = (sR.r - sL.r) * 26.0 * u_reliefStrength;
  float bDy = (sU.r - sD.r) * 26.0 * u_reliefStrength;
  vec3 bathNormal = normalize(vec3(-bDx, -bDy, 1.0));
  float bathShade = clamp(dot(bathNormal, lightDir), 0.25, 1.35);

  // Rich oceanographic bathymetry color ramp (deep trenches -> abyssal plains -> mid-ocean ridges -> continental shelf)
  vec3 colTrench = vec3(0.015, 0.036, 0.072);
  vec3 colAbyss  = vec3(0.025, 0.062, 0.122);
  vec3 colRidge  = vec3(0.048, 0.115, 0.205);
  vec3 colShelf  = vec3(0.088, 0.200, 0.325);

  vec3 oceanCol = mix(colTrench, colAbyss, smoothstep(0.0, 0.36, bathNorm));
  oceanCol = mix(oceanCol, colRidge, smoothstep(0.36, 0.72, bathNorm));
  oceanCol = mix(oceanCol, colShelf, smoothstep(0.72, 1.0, bathNorm));

  // Modulate with directional seafloor ridge lighting
  oceanCol *= mix(0.78, 1.24, clamp((bathShade - 0.35) * 1.15, 0.0, 1.0));

  // Subtle bathymetric depth contour lines (shelf break, abyssal terraces, ocean basins)
  float bathContour = contourLine(bathNorm, 0.14, 1.15) * 0.20 * u_contourStrength;
  oceanCol += vec3(0.14, 0.34, 0.56) * bathContour;

  // --- LAND TOPOGRAPHY ---
  // Combine continuous elevation (G) + Natural Earth shaded relief (R) + GPU normal hillshade
  float elevCurve = pow(clamp(landElev, 0.0, 1.0), 0.72);
  float lDx = ((sR.g - sL.g) * 6.5 + (sR.r - sL.r) * 2.4) * u_reliefStrength;
  float lDy = ((sU.g - sD.g) * 6.5 + (sU.r - sD.r) * 2.4) * u_reliefStrength;
  vec3 landNormal = normalize(vec3(-lDx, -lDy, 1.0));
  float landHill = clamp(dot(landNormal, lightDir), 0.25, 1.35);

  // Natural Earth shaded relief factor centered around ~0.68
  float neRelief = clamp((reliefGray - 0.38) / 0.46, 0.0, 1.0);
  float combinedShade = mix(neRelief, landHill, 0.58);

  // Dark cartographic hypsometric palette: obsidian coastal plains -> slate highlands -> cool granite peaks
  vec3 colLowland  = vec3(0.075, 0.104, 0.148);
  vec3 colUpland   = vec3(0.112, 0.155, 0.212);
  vec3 colPlateau  = vec3(0.165, 0.222, 0.295);
  vec3 colAlpine   = vec3(0.245, 0.320, 0.410);
  vec3 colPeak     = vec3(0.365, 0.455, 0.555);

  vec3 landCol = mix(colLowland, colUpland, smoothstep(0.0, 0.24, elevCurve));
  landCol = mix(landCol, colPlateau, smoothstep(0.24, 0.52, elevCurve));
  landCol = mix(landCol, colAlpine, smoothstep(0.52, 0.78, elevCurve));
  landCol = mix(landCol, colPeak, smoothstep(0.78, 1.0, elevCurve));

  // Apply sculpted relief lighting
  landCol *= mix(0.68, 1.34, clamp(combinedShade, 0.0, 1.0));

  // Subtle warm-slate highland sheen on sunlit mountain ridges
  float ridgeSpec = pow(max(landHill - 0.65, 0.0), 2.0) * elevCurve * 0.28 * u_reliefStrength;
  landCol += vec3(0.45, 0.58, 0.74) * ridgeSpec;

  // Crisp topographic elevation contours
  float landContour = contourLine(elevCurve, 0.125, 1.1) * 0.22 * u_contourStrength;
  landCol += vec3(0.26, 0.39, 0.54) * landContour * smoothstep(0.04, 0.20, elevCurve);

  // --- OPTIONAL PER-COUNTRY CHOROPLETH LENS (RPKI / IPv6 / VOLATILITY) ---
  if (u_choroplethMix > 0.002) {
    float cidRaw = texture(u_countryIdTex, equirectUv).r;
    int cid = int(floor(cidRaw * 255.0 + 0.5));
    if (cid > 0) {
      vec4 choro = texture(u_countryPaletteTex, vec2((float(cid) + 0.5) / 256.0, 0.5));
      float reliefMod = mix(0.76, 1.24, clamp(combinedShade, 0.0, 1.0));
      vec3 tintedLand = choro.rgb * reliefMod + vec3(0.20, 0.28, 0.38) * ridgeSpec * 0.45;
      landCol = mix(landCol, tintedLand, choro.a * u_choroplethMix);

      // Subtle crisp dark country borders when choropleth lens is active
      vec2 bStep = vec2(1.0 / 4096.0, 1.0 / 2048.0);
      int cidL = int(floor(texture(u_countryIdTex, vec2(fract(equirectUv.x - bStep.x), equirectUv.y)).r * 255.0 + 0.5));
      int cidR = int(floor(texture(u_countryIdTex, vec2(fract(equirectUv.x + bStep.x), equirectUv.y)).r * 255.0 + 0.5));
      int cidU = int(floor(texture(u_countryIdTex, vec2(equirectUv.x, clamp(equirectUv.y - bStep.y, 0.0, 1.0))).r * 255.0 + 0.5));
      int cidD = int(floor(texture(u_countryIdTex, vec2(equirectUv.x, clamp(equirectUv.y + bStep.y, 0.0, 1.0))).r * 255.0 + 0.5));
      bool isBorder = (cidL != cid && cidL > 0) || (cidR != cid && cidR > 0) || (cidU != cid && cidU > 0) || (cidD != cid && cidD > 0);
      if (isBorder) {
        landCol = mix(landCol, vec3(0.03, 0.055, 0.095), 0.62 * u_choroplethMix);
      }
    }
  }

  // Blend ocean & land smoothly using the crisp land mask
  float isLand = smoothstep(0.38, 0.62, landMask);
  vec3 mapCol = mix(oceanCol, landCol, isLand);

  // Luminous crisp coastline rim where land meets sea
  float coastEdge = 1.0 - abs(landMask * 2.0 - 1.0);
  coastEdge = smoothstep(0.15, 0.85, coastEdge);
  float maskGrad = length(vec2(sR.b - sL.b, sU.b - sD.b));
  float coastLine = clamp(coastEdge * 0.55 + smoothstep(0.12, 0.75, maskGrad) * 0.85, 0.0, 1.0);
  mapCol = mix(mapCol, vec3(0.22, 0.44, 0.66), coastLine * 0.62);

  // --- LIVE SOLAR DAY/NIGHT TERMINATOR ---
  float dayFactor = 1.0;
  float nightCityMask = 0.0;
  if (u_solarEnabled > 0.5) {
    float cosLat = cos(latRad);
    vec3 spherePos = vec3(cosLat * cos(lonRad), sin(latRad), cosLat * sin(lonRad));
    float sunDot = dot(spherePos, u_sunDir);
    dayFactor = smoothstep(-0.12, 0.10, sunDot);
    // City IP lights appear smoothly only on the night hemisphere (clean daytime land)
    nightCityMask = smoothstep(0.06, -0.18, sunDot);
    // Keep choropleth & backbone layers evenly legible across the night hemisphere
    float lensFlat = max(u_choroplethMix, u_backboneMix);
    vec3 nightTint = mix(vec3(0.32, 0.40, 0.58), vec3(0.76, 0.80, 0.88), lensFlat * 0.82);
    vec3 dayTint = mix(vec3(1.16, 1.15, 1.12), vec3(1.06, 1.06, 1.06), lensFlat * 0.75);
    mapCol *= mix(nightTint, dayTint, dayFactor);
  }

  // Darken terrain slightly in Backbone mode so highlighted cables & peering hubs pop
  if (u_backboneMix > 0.002) {
    mapCol *= mix(1.0, 0.66, u_backboneMix);
  }

  // --- FULL-RESOLUTION NIGHT-ONLY CITY IP ALLOCATION LAYER (map.kmcd.dev) ---
  if (u_cityIpsOpacity > 0.005 && nightCityMask > 0.002) {
    vec2 citySample = texture(u_cityIpsTex, equirectUv).rg;
    float cityCore = citySample.r;
    float cityHub = citySample.g;
    float layerFade = (1.0 - u_choroplethMix * 0.78) * (1.0 - u_backboneMix);
    vec3 cityTint = mix(
      vec3(0.76, 0.86, 0.98),
      vec3(1.0, 0.82, 0.46),
      smoothstep(0.06, 0.72, cityHub)
    );
    mapCol += cityTint * cityCore * 0.76 * nightCityMask * u_cityIpsOpacity * layerFade;
    mapCol += vec3(1.0, 0.74, 0.34) * cityHub * 0.28 * nightCityMask * u_cityIpsOpacity * layerFade;
  }

  // --- INTERNET BACKBONE PEERING CITIES LAYER (map.kmcd.dev) ---
  if (u_backboneMix > 0.002) {
    vec2 peerSample = texture(u_peeringCitiesTex, equirectUv).rg;
    float peerCore = smoothstep(0.10, 0.95, peerSample.r);
    float peerHalo = peerSample.g;
    vec3 peerCol = mix(
      vec3(0.68, 0.36, 0.98),
      vec3(1.0, 0.93, 1.0),
      smoothstep(0.14, 0.78, peerCore)
    );
    mapCol += peerCol * peerCore * 0.95 * u_backboneMix;
    mapCol += vec3(0.76, 0.34, 0.98) * peerHalo * 0.44 * u_backboneMix;
  }

  // --- ANALYTICAL MOLLWEIDE GRATICULE (15 deg grid, Equator & Prime Meridian) ---
  float latDeg = latRad * (180.0 / PI);
  float lonDeg = lonRad * (180.0 / PI);
  float latGrid = contourLine(latDeg + 90.0, 15.0, 1.05);
  float lonGrid = contourLine(lonDeg + 180.0, 15.0, 1.05);
  float grid = max(latGrid, lonGrid);

  float eqLine = 1.0 - smoothstep(0.0, max(fwidth(latDeg), 0.05) * 1.4, abs(latDeg));
  float pmLine = 1.0 - smoothstep(0.0, max(fwidth(lonDeg), 0.05) * 1.4, abs(lonDeg));
  float majorGrid = max(eqLine, pmLine);

  mapCol = mix(mapCol, vec3(0.24, 0.42, 0.64), grid * mix(0.08, 0.045, isLand));
  mapCol = mix(mapCol, vec3(0.28, 0.48, 0.72), majorGrid * 0.08);

  // Use the same projected borders as the analytical lenses. Keep the red
  // stroke inside the affected country, including along coastlines.
  if (u_hasCountryAlerts) {
    vec2 stroke = max(1.5 * fwidth(equirectUv), 1.0 / vec2(textureSize(u_countryIdTex, 0)));
    float country = texture(u_countryIdTex, equirectUv).r;
    int id = int(country * 255.0 + 0.5);
    float opacity = u_alertOpacity[id / 4][id % 4];
    if (opacity > 0.0) {
      vec2 dx = vec2(stroke.x, 0.0);
      vec2 dy = vec2(0.0, stroke.y);
      bool border = texture(u_countryIdTex, equirectUv + dx).r != country ||
                    texture(u_countryIdTex, equirectUv - dx).r != country ||
                    texture(u_countryIdTex, equirectUv + dy).r != country ||
                    texture(u_countryIdTex, equirectUv - dy).r != country;
      vec3 fill = mix(mapCol, vec3(0.86, 0.035, 0.07), 0.52);
      mapCol = mix(mapCol, border ? vec3(1.0, 0.16, 0.20) : fill, opacity);
    }
  }

  // Smooth feathered Mollweide globe horizon & atmospheric limb darkening
  float limb = smoothstep(1.005, 0.76, r2);
  mapCol *= mix(0.36, 1.0, limb);

  float featherW = max(fwR * 2.0, 0.032);
  float insideMask = 1.0 - smoothstep(1.005 - featherW, 1.005, r2);
  float rimGlow = exp(-abs(outerDist) * 16.0) * 0.085;
  vec3 outerCol = voidCol + vec3(0.09, 0.24, 0.42) * exp(-max(outerDist, 0.0) * 14.0) * 0.13;

  vec3 finalCol = mix(outerCol, mapCol, insideMask) + vec3(0.16, 0.36, 0.58) * rimGlow;
  outColor = vec4(finalCol, 1.0);
}
`;

/**
 * Pass 1b: GPU Submarine Fiber-Optic Cables (736 systems, 16,716 curved Mollweide segments).
 * Drawn with additive-alpha directly into the cached base map FBO so major chokepoints
 * (Trans-Atlantic, Mediterranean, Red Sea, Malacca) naturally brighten like real fiber arteries.
 */
export const CABLE_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_pos;
layout(location = 1) in float a_tint;

uniform vec2 u_resolution;
uniform vec2 u_camCenter;
uniform float u_camZoom;
uniform float u_mapScale;
uniform float u_yOffset;

out float v_tint;
out vec2 v_mPos;

void main() {
  float aspect = u_resolution.x / max(u_resolution.y, 1.0);
  float halfH = 1.0 / u_mapScale;
  float halfW = halfH * aspect;

  vec2 camRel = (a_pos - u_camCenter) * u_camZoom;
  vec2 ndc = vec2(
    camRel.x / halfW,
    camRel.y / halfH + u_yOffset
  );
  gl_Position = vec4(ndc, 0.0, 1.0);
  v_tint = a_tint;
  v_mPos = a_pos;
}
`;

export const CABLE_FRAG = `#version 300 es
precision highp float;

in float v_tint;
in vec2 v_mPos;
out vec4 outColor;

uniform float u_cableAlpha;

void main() {
  // Smoothly fade cables as they reach the Mollweide antimeridian horizon
  float r2 = (v_mPos.x * v_mPos.x) * 0.25 + (v_mPos.y * v_mPos.y);
  float edgeFade = smoothstep(1.002, 0.84, r2);
  if (edgeFade < 0.004) discard;

  // Subtle oceanic fiber-optic palette variation across cable systems
  vec3 c1 = vec3(0.10, 0.72, 0.86); // Glacial cyan
  vec3 c2 = vec3(0.16, 0.84, 0.78); // Seafoam turquoise
  vec3 c3 = vec3(0.24, 0.62, 0.96); // Deep cobalt-aqua
  vec3 col = v_tint < 0.5
    ? mix(c1, c2, v_tint * 2.0)
    : mix(c2, c3, (v_tint - 0.5) * 2.0);
  outColor = vec4(col, u_cableAlpha * edgeFade);
}
`;

/**
 * Pass 1c: GPU Submarine Cable Landing Stations (1,930 coastal termination points).
 */
export const CABLE_FLOW_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_pos;
layout(location = 1) in float a_dist;
layout(location = 2) in float a_phase; // sign = travel direction (+1/-1), fract(abs) = per-cable seed

uniform vec2 u_resolution;
uniform vec2 u_camCenter;
uniform float u_camZoom;
uniform float u_mapScale;
uniform float u_yOffset;

out float v_dist;
out float v_phase;
out vec2 v_mPos;

void main() {
  float aspect = u_resolution.x / max(u_resolution.y, 1.0);
  float halfH = 1.0 / u_mapScale;
  float halfW = halfH * aspect;

  vec2 camRel = (a_pos - u_camCenter) * u_camZoom;
  vec2 ndc = vec2(
    camRel.x / halfW,
    camRel.y / halfH + u_yOffset
  );
  gl_Position = vec4(ndc, 0.0, 1.0);
  v_dist = a_dist;
  v_phase = a_phase;
  v_mPos = a_pos;
}
`;

export const CABLE_FLOW_FRAG = `#version 300 es
precision highp float;

in float v_dist;
in float v_phase;
in vec2 v_mPos;
out vec4 outColor;

uniform float u_time;
uniform float u_intensity;

void main() {
  float r2 = (v_mPos.x * v_mPos.x) * 0.25 + (v_mPos.y * v_mPos.y);
  float edgeFade = smoothstep(1.002, 0.84, r2);
  if (edgeFade < 0.004) discard;

  float dir = v_phase >= 0.0 ? 1.0 : -1.0;
  float seed = fract(abs(v_phase));
  float speed = 0.15 + 0.11 * seed;
  float spacing = 0.48 + 0.28 * fract(seed * 7.31);
  float u = fract((v_dist * dir) / spacing - u_time * speed + seed * 3.7);

  // Clean, well-spaced optical packets gliding along submarine fiber corridors
  float tail = pow(smoothstep(0.74, 0.985, u), 3.6) * smoothstep(1.0, 0.985, u);
  float head = smoothstep(0.958, 0.992, u) * smoothstep(1.0, 0.992, u);
  float energy = (tail * 0.62 + head * 1.15) * u_intensity * edgeFade;
  if (energy < 0.008) discard;

  vec3 col = mix(vec3(0.18, 0.88, 1.0), vec3(0.94, 0.99, 1.0), clamp(head * 1.35, 0.0, 1.0));
  outColor = vec4(col * energy, 0.0);
}
`;

export const LANDING_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_pos;

uniform vec2 u_resolution;
uniform vec2 u_camCenter;
uniform float u_camZoom;
uniform float u_mapScale;
uniform float u_yOffset;
uniform float u_pointSize;

out float v_edgeFade;

void main() {
  float aspect = u_resolution.x / max(u_resolution.y, 1.0);
  float halfH = 1.0 / u_mapScale;
  float halfW = halfH * aspect;

  vec2 camRel = (a_pos - u_camCenter) * u_camZoom;
  vec2 ndc = vec2(
    camRel.x / halfW,
    camRel.y / halfH + u_yOffset
  );
  gl_Position = vec4(ndc, 0.0, 1.0);
  gl_PointSize = u_pointSize * mix(1.0, 1.65, clamp((u_camZoom - 1.0) * 0.45, 0.0, 1.0));
  float r2 = (a_pos.x * a_pos.x) * 0.25 + (a_pos.y * a_pos.y);
  v_edgeFade = smoothstep(1.002, 0.88, r2);
}
`;

export const LANDING_FRAG = `#version 300 es
precision highp float;

in float v_edgeFade;
out vec4 outColor;
uniform float u_alpha;

void main() {
  if (v_edgeFade < 0.004) discard;
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float d = length(p);
  if (d > 1.0) discard;
  float core = exp(-d * d * 4.5);
  outColor = vec4(vec3(0.45, 0.92, 0.98), core * u_alpha * v_edgeFade);
}
`;

/**
 * Pass 2: GPU-Instanced BGP Pulse & Anomaly Shader (32,768 simultaneous pulses in 1 draw call).
 *
 * Instance attributes:
 *   a_pos    (location 1): vec2(mx, my) in normalized Mollweide space
 *   a_timing (location 2): vec2(startTimeSec, durationSec)
 *   a_params (location 3): vec2(maxRadiusNorm, shapeId)
 *   a_color  (location 4): vec4(r, g, b, intensity)
 */
export const PULSE_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_quad;
layout(location = 1) in vec2 a_pos;
layout(location = 2) in vec2 a_timing;
layout(location = 3) in vec2 a_params;
layout(location = 4) in vec4 a_color;

uniform float u_time;
uniform vec2 u_resolution;
uniform vec2 u_camCenter;
uniform float u_camZoom;
uniform float u_mapScale;
uniform float u_yOffset;

out vec2 v_local;
out float v_progress;
out float v_shape;
out vec4 v_color;

void main() {
  float duration = max(a_timing.y, 0.001);
  float progress = (u_time - a_timing.x) / duration;

  if (progress < 0.0 || progress > 1.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    v_progress = -1.0;
    return;
  }

  float shape = a_params.y;
  // Ease-out radial expansion for shockwaves; breach X (shape 2) and target lock (shape 4) hold steady quads
  float remP = max(1.0 - progress, 0.0);
  float eased = 1.0 - pow(remP, 2.6);
  float worldRadius;
  if (shape > 3.5) {
    worldRadius = a_params.x * 1.38;
  } else if (shape > 1.5 && shape < 2.5) {
    worldRadius = a_params.x * 1.18;
  } else {
    worldRadius = a_params.x * (0.14 + 0.86 * eased);
  }
  // Dampen pulse radius slightly when zoomed in so regional detail stays crisp
  worldRadius /= pow(max(u_camZoom, 1.0), 0.42);

  float aspect = u_resolution.x / max(u_resolution.y, 1.0);
  float halfH = 1.0 / u_mapScale;
  float halfW = halfH * aspect;

  vec2 camRel = (a_pos - u_camCenter) * u_camZoom;
  vec2 worldPt = camRel + a_quad * worldRadius;

  vec2 ndc = vec2(
    worldPt.x / halfW,
    worldPt.y / halfH + u_yOffset
  );

  gl_Position = vec4(ndc, 0.0, 1.0);
  v_local = a_quad;
  v_progress = progress;
  v_shape = shape;
  v_color = a_color;
}
`;

export const PULSE_FRAG = `#version 300 es
precision highp float;

in vec2 v_local;
in float v_progress;
in float v_shape;
in vec4 v_color;

uniform float u_pulseAlpha;

out vec4 outColor;

void main() {
  vec2 p = v_local;
  float px = max(max(fwidth(p.x), fwidth(p.y)), 0.004);
  if (v_progress < 0.0 || v_progress > 1.0 || u_pulseAlpha <= 0.002) discard;

  float d = length(p);
  if (d > 1.0 && v_shape < 0.5) discard;

  // Hold high-intensity error pulses solidly visible longer before fading out
  float isError = smoothstep(0.70, 0.95, v_color.a);
  float fade = mix(pow(1.0 - v_progress, 1.45), pow(1.0 - v_progress, 0.78), isError);
  float intensity = 0.0;
  float coreHot = 0.0;

  if (v_shape < 0.5) {
    // Shape 0: Crisp luminous shockwave ring + pinpoint core flash
    float ringPos = 0.86;
    float ringWidth = mix(mix(0.15, 0.07, v_progress), mix(0.20, 0.11, v_progress), isError);
    float dr0 = (d - ringPos) / ringWidth;
    float ring = exp(-dr0 * dr0);
    float innerTrail = (1.0 - smoothstep(0.28, 0.92, d)) * mix(0.14, 0.38, isError) * (1.0 - v_progress * 0.75);
    float core = exp(-d * d * mix(34.0, 22.0, isError)) * pow(max(1.0 - v_progress, 0.0001), mix(2.4, 1.4, isError)) * mix(0.95, 1.35, isError);
    intensity = (ring * mix(0.88, 1.15, isError) + innerTrail + core) * fade;
    coreHot = core * 0.55;
  } else if (v_shape < 1.5) {
    // Shape 1: Diamond / Square pulse (Route Leak)
    float sd = abs(p.x) + abs(p.y);
    if (sd > 1.05) discard;
    float dr1 = (sd - 0.85) / 0.125;
    float ring = exp(-dr1 * dr1);
    float innerFill = (1.0 - smoothstep(0.20, 0.92, sd)) * 0.34 * (1.0 - v_progress * 0.7);
    float core = exp(-sd * sd * 18.0) * pow(max(1.0 - v_progress, 0.0001), 1.4) * 1.15;
    intensity = (ring * 1.18 + innerFill + core) * fade;
    coreHot = core * 0.45;
  } else if (v_shape < 2.5) {
    // Shape 2: Diagonal X / Breach Mark (Hijack / Bogon)
    // Two 45-degree bars slash across the epicenter in quick succession with an intersection flash & X echo
    float t = v_progress;
    vec2 dp = vec2(p.x + p.y, p.y - p.x) * 0.70710678;

    float armL = 0.66;
    float barW = max(0.060, px * 1.8);
    float haloW = max(0.135, px * 3.6);

    // Sequential slash-slash draw-in
    float s1 = clamp(t / 0.14, 0.0, 1.0);
    float rem1 = 1.0 - s1;
    float s1e = 1.0 - rem1 * rem1 * rem1;
    float end1 = mix(-armL, armL, s1e);
    float dSlash1 = length(vec2(dp.x - clamp(dp.x, -armL, end1), dp.y));
    float vis1 = smoothstep(0.0, 0.02, t);

    float s2 = clamp((t - 0.09) / 0.14, 0.0, 1.0);
    float rem2 = 1.0 - s2;
    float s2e = 1.0 - rem2 * rem2 * rem2;
    float end2 = mix(-armL, armL, s2e);
    float dSlash2 = length(vec2(dp.x, dp.y - clamp(dp.y, -armL, end2)));
    float vis2 = smoothstep(0.09, 0.11, t);

    float fill1 = (1.0 - smoothstep(barW * 0.62, barW * 1.18, dSlash1)) * vis1;
    float fill2 = (1.0 - smoothstep(barW * 0.62, barW * 1.18, dSlash2)) * vis2;
    float h1 = dSlash1 / haloW;
    float h2 = dSlash2 / haloW;
    float glow1 = exp(-h1 * h1) * vis1;
    float glow2 = exp(-h2 * h2) * vis2;

    float barBody = max(fill1, fill2);
    float barGlow = max(glow1, glow2);

    // Crisp flash right as slash 2 crosses slash 1
    float dCross = (t - 0.18) / 0.05;
    float crossFlash = exp(-dCross * dCross);
    float env = smoothstep(0.0, 0.03, t) * (1.0 - smoothstep(0.64, 1.0, t));
    float holdPulse = 0.90 + 0.10 * sin(t * 24.0) * smoothstep(0.24, 0.34, t);

    // Subtle X-shaped expanding breach echo after crossing (no circular ring)
    float echoT = clamp((t - 0.18) / 0.32, 0.0, 1.0);
    float remE = 1.0 - echoT;
    float echoScale = mix(1.02, 1.42, 1.0 - remE * remE);
    vec2 edp = dp / echoScale;
    float dEcho1 = length(vec2(edp.x - clamp(edp.x, -armL, armL), edp.y));
    float dEcho2 = length(vec2(edp.x, edp.y - clamp(edp.y, -armL, armL)));
    float dEcho = min(dEcho1, dEcho2);
    float echoNorm = abs(dEcho - barW * 0.95) / max(0.028, px * 1.3);
    float echoX = exp(-echoNorm * echoNorm) * step(0.18, t) * remE * remE * 0.68;

    // Hot white spark at the crossing point
    float core = exp(-d * d * 78.0) * (0.75 + crossFlash * 1.45) * vis2;

    intensity = ((barBody * 1.18 + barGlow * 0.52) * (holdPulse + crossFlash * 0.45) + echoX + core) * env;
    coreHot = (core * 0.85 + barBody * crossFlash * 0.55) * env;
  } else if (v_shape < 3.5) {
    // Shape 3: Equilateral Triangle Shockwave (DDoS Mitigation)
    const float k = 1.7320508;
    vec2 tp = p * 1.15;
    tp.x = abs(tp.x) - 0.72;
    tp.y = tp.y + 0.42;
    if (tp.x + k * tp.y > 0.0) {
      tp = vec2(tp.x - k * tp.y, -k * tp.x - tp.y) * 0.5;
    }
    tp.x -= clamp(tp.x, -1.44, 0.0);
    float triDist = -length(tp) * sign(tp.y);
    float dr3 = triDist / 0.13;
    float ring = exp(-dr3 * dr3) * step(triDist, 0.25);
    float innerFill = (1.0 - smoothstep(-0.45, 0.15, triDist)) * 0.28 * (1.0 - v_progress * 0.7);
    float core = exp(-d * d * 16.0) * pow(max(1.0 - v_progress, 0.0001), 1.5) * 1.05;
    intensity = (ring * 1.15 + innerFill + core) * fade;
    coreHot = core * 0.45;
  } else {
    // Shape 4: Gundam-style Target Lock Reticle (Outage)
    // Converging rotated corner brackets snap inward, double-blink on lock, emit a ping ring, and hold
    float t = v_progress;
    float strokeW = max(0.028, px * 1.25);
    float haloW = max(0.078, px * 2.9);

    float acq = clamp(t / 0.22, 0.0, 1.0);
    float remAcq = 1.0 - acq;
    float acqEase = 1.0 - remAcq * remAcq * remAcq;
    float overshoot = sin(clamp((t - 0.16) / 0.12, 0.0, 1.0) * 3.14159265) * 0.032;
    float disengage = smoothstep(0.82, 1.0, t);

    float env = smoothstep(0.0, 0.035, t) * (1.0 - smoothstep(0.76, 1.0, t));
    float dLock = (t - 0.22) / 0.042;
    float lockFlash = exp(-dLock * dLock);
    float dBlink1 = (t - 0.23) / 0.026;
    float dBlink2 = (t - 0.35) / 0.026;
    float lockBlink = max(exp(-dBlink1 * dBlink1), exp(-dBlink2 * dBlink2) * 0.85);
    float holdPulse = 0.90 + 0.10 * sin(t * 26.0) * smoothstep(0.35, 0.45, t);

    // 1. Four converging corner L-brackets rotating into square alignment
    float boxR = mix(0.74, 0.48, acqEase) - overshoot + disengage * 0.07;
    float armLen = boxR * 0.45;
    float bAng = (1.0 - acqEase) * 0.36;
    float bc = cos(bAng);
    float bs = sin(bAng);
    vec2 bp = vec2(p.x * bc - p.y * bs, p.x * bs + p.y * bc);
    vec2 bq = abs(bp);
    float dBrkH = length(vec2(bq.x - clamp(bq.x, boxR - armLen, boxR), bq.y - boxR));
    float dBrkV = length(vec2(bq.x - boxR, bq.y - clamp(bq.y, boxR - armLen, boxR)));
    float dBrk = min(dBrkH, dBrkV);
    float brkS = dBrk / strokeW;
    float brkH = dBrk / haloW;
    float brackets = exp(-brkS * brkS) * 1.18 + exp(-brkH * brkH) * 0.36;

    // 2. Cardinal N/S/E/W crosshair ticks sliding inward on lock
    float tickReveal = smoothstep(0.08, 0.22, t);
    float tickSlide = (1.0 - tickReveal) * 0.15 + disengage * 0.06;
    vec2 aq = abs(p);
    float tIn = 0.32 + tickSlide;
    float tOut = 0.62 + tickSlide;
    float dTickH = length(vec2(aq.x - clamp(aq.x, tIn, tOut), aq.y));
    float dTickV = length(vec2(aq.x, aq.y - clamp(aq.y, tIn, tOut)));
    float dTick = min(dTickH, dTickV);
    float tickS = dTick / (strokeW * 0.88);
    float tickH = dTick / (haloW * 0.85);
    float ticks = (exp(-tickS * tickS) * 1.05 + exp(-tickH * tickH) * 0.28) * tickReveal;

    // 3. Counter-rotating inner segmented targeting ring (4 diagonal arcs)
    float ringR = mix(0.42, 0.25, acqEase);
    float rAng = -0.95 * (1.0 - acqEase);
    float rc = cos(rAng);
    float rs = sin(rAng);
    vec2 rp = vec2(p.x * rc - p.y * rs, p.x * rs + p.y * rc);
    float diagMask = smoothstep(0.24, 0.35, min(abs(rp.x), abs(rp.y)) / max(length(rp), 0.0001));
    float dRing = abs(d - ringR);
    float ringS = dRing / (strokeW * 0.78);
    float ringH = dRing / (haloW * 0.75);
    float innerRing = (exp(-ringS * ringS) * 0.85 + exp(-ringH * ringH) * 0.22) * diagMask;

    // 4. Center target pip + subtle HUD tint inside locked frame
    float centerPip = exp(-d * d * 210.0) * (0.95 + lockBlink * 1.35);
    float innerBoxMask = (1.0 - smoothstep(boxR - 0.03, boxR + 0.02, max(bq.x, bq.y))) * smoothstep(0.16, 0.26, t);
    float hudTint = innerBoxMask * (0.11 + lockFlash * 0.18);

    // 5. Confirmation ping expanding outward at the exact lock-on frame
    float pingT = clamp((t - 0.22) / 0.26, 0.0, 1.0);
    float remPing = 1.0 - pingT;
    float pingR = mix(0.48, 0.92, 1.0 - remPing * remPing);
    float pingEnv = step(0.22, t) * remPing * remPing;
    float dPing = (d - pingR) / max(0.036, px * 1.5);
    float pingRing = exp(-dPing * dPing) * pingEnv * 0.90;

    float reticle = (brackets + ticks + innerRing) * (holdPulse + lockFlash * 0.55 + lockBlink * 0.30);
    intensity = (reticle + centerPip + hudTint + pingRing) * env;
    coreHot = (centerPip * 0.75 + (brackets + ticks) * (lockFlash * 0.65 + lockBlink * 0.32)) * env;
  }

  intensity *= v_color.a * u_pulseAlpha;
  if (intensity < 0.002) discard;

  float coreWhiteMix = mix(0.32, 0.22, isError);
  vec3 col = v_color.rgb * intensity + vec3(1.0, 0.94, 0.92) * coreHot * v_color.a * u_pulseAlpha * coreWhiteMix;
  // Store opacity weight in alpha so strong error pulses occlude bright map terrain cleanly
  float opacity = clamp(intensity * mix(0.32, 1.45, isError), 0.0, 1.0);
  outColor = vec4(col, opacity);
}
`;

/**
 * Shared 2D simplex noise + curl potential helpers for organic fluid-fire advection and flame wisps.
 */
const GLSL_SIMPLEX_2D = `
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec2 mod289(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec3 permute(vec3 x) { return mod289(((x * 34.0) + 1.0) * x); }

float snoise(vec2 v) {
  const vec4 C = vec4(
    0.211324865405187,
    0.366025403784439,
    -0.577350269189626,
    0.024390243902439
  );
  vec2 i = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod289(i);
  vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
  m = m * m;
  m = m * m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
  vec3 g;
  g.x = a0.x * x0.x + h.x * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}
`;

/**
 * Pass 2c-1: Smooth Thermal Persistence & Gentle Diffusion (Snapshot / Timelapse Mode).
 * Advances a persistent HDR ping-pong density field with smooth exponential cooling,
 * subtle isotropic diffusion, and whisper-light organic micro-flow so minute-to-minute
 * BGP transitions glide smoothly like a fluid without drifting off real city locations.
 */
export const HEATMAP_ADVECT_FRAG = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_prevHeatTex;
uniform vec2 u_resolution;
uniform vec2 u_camCenter;
uniform float u_camZoom;
uniform float u_mapScale;
uniform float u_yOffset;
uniform float u_time;
uniform float u_dt;
uniform vec4 u_decay; // exp(-dt / tau) for (R_announcements, G_turbulence, B_errors, A_afterglow)
${GLSL_SIMPLEX_2D}
void main() {
  float aspect = u_resolution.x / max(u_resolution.y, 1.0);
  float halfH = 1.0 / u_mapScale;
  float halfW = halfH * aspect;
  vec2 centered = (v_uv - vec2(0.5, 0.5 + u_yOffset * 0.5)) * 2.0;
  vec2 m = vec2(centered.x * halfW, centered.y * halfH) / u_camZoom + u_camCenter;
  float r2 = (m.x * m.x) * 0.25 + (m.y * m.y);
  float globeMask = smoothstep(1.003, 0.93, r2);
  if (globeMask < 0.002) {
    outColor = vec4(0.0);
    return;
  }

  // Whisper-subtle divergence-free micro-flow keeps transitions fluid while staying strictly anchored to cities
  float n1 = snoise(m * 9.0 + vec2(u_time * 0.12, -u_time * 0.10));
  float n2 = snoise(m * 9.0 + vec2(-u_time * 0.11 + 5.7, u_time * 0.13 + 2.3));
  vec2 microVel = vec2(n1, n2) * 0.0014;
  vec2 uvVel = microVel * vec2(u_camZoom / (2.0 * halfW), u_camZoom / (2.0 * halfH));
  vec2 uvBack = clamp(v_uv - uvVel * u_dt, vec2(0.001), vec2(0.999));

  // Gentle 5-tap isotropic diffusion softens cell transitions without blurring neighboring metros together
  vec2 texel = (0.72 / max(u_resolution, vec2(1.0)));
  vec4 c0 = texture(u_prevHeatTex, uvBack);
  vec4 cL = texture(u_prevHeatTex, clamp(uvBack - vec2(texel.x, 0.0), vec2(0.001), vec2(0.999)));
  vec4 cR = texture(u_prevHeatTex, clamp(uvBack + vec2(texel.x, 0.0), vec2(0.001), vec2(0.999)));
  vec4 cD = texture(u_prevHeatTex, clamp(uvBack - vec2(0.0, texel.y), vec2(0.001), vec2(0.999)));
  vec4 cU = texture(u_prevHeatTex, clamp(uvBack + vec2(0.0, texel.y), vec2(0.001), vec2(0.999)));
  vec4 avg = 0.25 * (cL + cR + cD + cU);

  float diffRate = clamp(u_dt * 1.45, 0.0, 0.12);
  vec4 diffused = mix(c0, avg, diffRate);

  vec3 cooledRgb = max(diffused.rgb * u_decay.rgb, vec3(0.0));
  float liveHeat = max(cooledRgb.r, max(cooledRgb.g, cooledRgb.b));
  float nextAfterglow = diffused.a * u_decay.a + liveHeat * (1.0 - u_decay.a);

  outColor = vec4(cooledRgb, max(nextAfterglow, 0.0)) * globeMask;
}
`;

/**
 * Pass 2c-2: Smooth GPU Heatmap Density Injection (Snapshot / Timelapse Mode).
 * Injects clean Gaussian density kernels into the persistent HDR heatmap field:
 *   R = routine BGP announcements
 *   G = link flaps, path hunting, and DDoS turbulence
 *   B = critical errors (outages, route leaks, hijacks, bogons)
 */
export const HEATMAP_SPLAT_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_quad;
layout(location = 1) in vec2 a_pos;      // Mollweide (mx, my)
layout(location = 2) in vec2 a_params;   // (worldRadius, softness)
layout(location = 3) in vec4 a_channels; // (r_base, g_turbulence, b_critical, a_unused)

uniform vec2 u_resolution;
uniform vec2 u_camCenter;
uniform float u_camZoom;
uniform float u_mapScale;
uniform float u_yOffset;

out vec2 v_local;
out vec2 v_mPos;
out float v_softness;
out vec3 v_channels;

void main() {
  float worldRadius = a_params.x / pow(max(u_camZoom, 1.0), 0.42);
  float aspect = u_resolution.x / max(u_resolution.y, 1.0);
  float halfH = 1.0 / u_mapScale;
  float halfW = halfH * aspect;

  vec2 mPos = a_pos + a_quad * (worldRadius / max(u_camZoom, 0.001));
  vec2 camRel = (a_pos - u_camCenter) * u_camZoom;
  vec2 worldPt = camRel + a_quad * worldRadius;

  vec2 ndc = vec2(
    worldPt.x / halfW,
    worldPt.y / halfH + u_yOffset
  );

  gl_Position = vec4(ndc, 0.0, 1.0);
  v_local = a_quad;
  v_mPos = mPos;
  v_softness = a_params.y;
  v_channels = a_channels.rgb;
}
`;

export const HEATMAP_SPLAT_FRAG = `#version 300 es
precision highp float;

in vec2 v_local;
in vec2 v_mPos;
in float v_softness;
in vec3 v_channels;

uniform float u_time;
uniform vec3 u_injectScale; // (1 - exp(-dt / tau)) per channel for framerate-invariant equilibrium

out vec4 outColor;

void main() {
  float d = length(v_local);
  if (d > 1.0) discard;

  // Clip cleanly inside the Mollweide globe horizon
  float r2 = (v_mPos.x * v_mPos.x) * 0.25 + (v_mPos.y * v_mPos.y);
  float edgeFade = smoothstep(1.003, 0.90, r2);
  if (edgeFade < 0.004) discard;

  // Clean smooth Gaussian density kernel tapering cleanly to zero at quad boundary
  float k = mix(4.2, 6.2, clamp(v_softness, 0.0, 1.0));
  float kernel = exp(-d * d * k) * smoothstep(1.0, 0.48, d) * edgeFade;
  if (kernel < 0.001) discard;

  // Keep u_time referenced so uniform location remains active
  float _t = u_time * 0.0;
  vec3 injected = v_channels * u_injectScale * (kernel + _t);
  outColor = vec4(injected, 0.0);
}
`;

/**
 * Pass 2d: Semantic 3-Channel BGP Thermal Heatmap Shading.
 * Clearly separates routine BGP announcements (steel-blue / cyan), flaps & turbulence (warm amber),
 * and critical errors / outages (crimson-red) with smooth energy-weighted blending so transitions
 * glide seamlessly without harsh color-snapping or whiteout.
 */
export const HEATMAP_COLOR_FRAG = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_heatTex;
uniform vec2 u_resolution;
uniform vec2 u_camCenter;
uniform float u_camZoom;
uniform float u_mapScale;
uniform float u_yOffset;
uniform float u_time;

vec3 rampAnnouncements(float t) {
  vec3 c0 = vec3(0.01, 0.16, 0.42); // Deep muted cobalt
  vec3 c1 = vec3(0.03, 0.34, 0.68); // Restrained ocean blue
  vec3 c2 = vec3(0.07, 0.50, 0.82); // Clean steel-cyan
  vec3 c3 = vec3(0.11, 0.62, 0.90); // Controlled cyan peak
  if (t < 0.35) return mix(c0, c1, t / 0.35);
  if (t < 0.75) return mix(c1, c2, (t - 0.35) / 0.40);
  return mix(c2, c3, (t - 0.75) / 0.25);
}

vec3 rampTurbulence(float t) {
  vec3 c0 = vec3(0.56, 0.18, 0.02); // Deep burnt amber
  vec3 c1 = vec3(0.84, 0.36, 0.04); // Rich copper-orange
  vec3 c2 = vec3(0.95, 0.48, 0.07); // Controlled glowing amber (never pastel yellow)
  if (t < 0.50) return mix(c0, c1, t / 0.50);
  return mix(c1, c2, (t - 0.50) / 0.50);
}

vec3 rampErrors(float t) {
  vec3 c0 = vec3(0.68, 0.02, 0.06); // Deep crimson
  vec3 c1 = vec3(0.96, 0.08, 0.10); // Focused alert scarlet
  vec3 c2 = vec3(1.00, 0.18, 0.12); // Bold crimson peak
  if (t < 0.50) return mix(c0, c1, t / 0.50);
  return mix(c1, c2, (t - 0.50) / 0.50);
}

void main() {
  float aspect = u_resolution.x / max(u_resolution.y, 1.0);
  float halfH = 1.0 / u_mapScale;
  float halfW = halfH * aspect;
  vec2 centered = (v_uv - vec2(0.5, 0.5 + u_yOffset * 0.5)) * 2.0;
  vec2 m = vec2(centered.x * halfW, centered.y * halfH) / u_camZoom + u_camCenter;
  float r2 = (m.x * m.x) * 0.25 + (m.y * m.y);
  float globeMask = smoothstep(1.002, 0.95, r2);
  if (globeMask < 0.002) {
    outColor = vec4(0.0);
    return;
  }

  vec4 raw = texture(u_heatTex, v_uv);
  // Balanced HDR compression with a restrained max-brightness ceiling so dense live continents never wash out
  float base = 1.0 - exp(-max(raw.r, 0.0) * 1.15);
  float turb = 1.0 - exp(-max(raw.g, 0.0) * 1.35);
  float crit = 1.0 - exp(-max(raw.b, 0.0) * 1.90);
  float _t = u_time * 0.0;

  float totalHeat = max(base, max(turb, crit)) + _t;
  float mask = smoothstep(0.025, 0.26, totalHeat) * globeMask;
  if (mask < 0.002) {
    outColor = vec4(0.0);
    return;
  }

  // Dark-glass luminance caps keep continents readable while letting flap storms and crimson outages stand out
  vec3 col = rampAnnouncements(base);
  float lum = 0.14 + 0.34 * pow(base, 1.05);

  float turbBlend = smoothstep(0.14, 0.58, turb);
  col = mix(col, rampTurbulence(turb), turbBlend * 0.90);
  lum = max(lum, (0.20 + 0.38 * pow(turb, 1.05)) * smoothstep(0.08, 0.44, turb));

  float critBlend = smoothstep(0.08, 0.38, crit);
  col = mix(col, rampErrors(crit), critBlend * 0.96);
  lum = max(lum, (0.36 + 0.46 * crit) * smoothstep(0.04, 0.30, crit));

  vec3 finalRgb = col * lum * mask;
  float opacity = clamp(mask * (0.32 + 0.30 * totalHeat) + critBlend * 0.28, 0.0, 0.78);
  outColor = vec4(finalRgb, opacity);
}
`;

/**
 * Pass 3: Separable 9-tap Gaussian blur for silky optical bloom around BGP hotspots.
 */
export const BLUR_FRAG = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_tex;
uniform vec2 u_direction; // (1/w, 0) or (0, 1/h)

const float WEIGHTS[5] = float[5](0.227027, 0.1945946, 0.1216216, 0.054054, 0.016216);

void main() {
  vec3 acc = texture(u_tex, v_uv).rgb * WEIGHTS[0];
  for (int i = 1; i < 5; i++) {
    vec2 off = u_direction * float(i) * 1.45;
    acc += texture(u_tex, v_uv + off).rgb * WEIGHTS[i];
    acc += texture(u_tex, v_uv - off).rgb * WEIGHTS[i];
  }
  outColor = vec4(acc, 1.0);
}
`;

/**
 * Pass 4: Filmic ACES-inspired highlight rolloff & composite of
 * Elevation/Bathymetry Base Map + Crisp Pulses + Optical Bloom.
 */
export const COMPOSITE_FRAG = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_mapTex;
uniform sampler2D u_pulseTex;
uniform sampler2D u_bloomTex;
uniform float u_bloomIntensity;
uniform float u_pulseDim;

vec3 softHighlightCompress(vec3 x) {
  // Smooth knee that lets stacked hotspots incandesce cleanly without harsh channel clipping
  vec3 a = x * (x + 0.18);
  vec3 b = x * (0.92 * x + 0.55) + 0.06;
  return clamp(a / b, 0.0, 1.0);
}

void main() {
  vec3 baseMap = texture(u_mapTex, v_uv).rgb;
  vec4 pulseSample = texture(u_pulseTex, v_uv);
  vec3 pulses = pulseSample.rgb * u_pulseDim;
  // Lift isolated low-energy pulses so single events read clearly on quiet regions,
  // while smoothly tapering to 1.0x where stacked pulses already have high energy.
  float pulsePeak = max(max(pulses.r, pulses.g), pulses.b);
  float soloBoost = mix(2.35, 1.0, smoothstep(0.05, 0.95, pulsePeak));
  pulses *= soloBoost;
  vec3 bloom = texture(u_bloomTex, v_uv).rgb * u_bloomIntensity * u_pulseDim;

  // Dim the base map underneath strong error pulses so crimson/violet alerts look rich & opaque
  float occlude = smoothstep(0.38, 1.0, pulseSample.a) * 0.78 * u_pulseDim;
  vec3 dimmedBase = baseMap * (1.0 - occlude);

  vec3 lightEnergy = pulses + bloom;
  // Subtle incandescent white core lift when massive routing storms stack at one hub
  float lum = dot(lightEnergy, vec3(0.2126, 0.7152, 0.0722));
  vec3 incandescent = mix(lightEnergy, vec3(lum), smoothstep(1.6, 4.5, lum) * 0.38);

  vec3 combined = dimmedBase + softHighlightCompress(incandescent * 1.18);

  // Subtle edge vignette to frame the 4K broadcast canvas
  vec2 vigUv = v_uv * 2.0 - 1.0;
  float vignette = 1.0 - dot(vigUv * vec2(0.45, 0.52), vigUv * vec2(0.45, 0.52)) * 0.28;
  combined *= clamp(vignette, 0.72, 1.0);

  outColor = vec4(combined, 1.0);
}
`;
