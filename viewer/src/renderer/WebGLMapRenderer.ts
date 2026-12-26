import { COUNTRY_TO_ID } from '../engine/countryIds';
import {
  BLUR_FRAG,
  CABLE_FLOW_FRAG,
  CABLE_FLOW_VERT,
  CABLE_FRAG,
  CABLE_VERT,
  COMPOSITE_FRAG,
  FULLSCREEN_VERT,
  HEATMAP_ADVECT_FRAG,
  HEATMAP_COLOR_FRAG,
  HEATMAP_SPLAT_FRAG,
  HEATMAP_SPLAT_VERT,
  LANDING_FRAG,
  LANDING_VERT,
  MAP_FRAG,
  PULSE_FRAG,
  PULSE_VERT,
} from './shaders';

export const MAX_GPU_PULSES = 8192;
const FLOATS_PER_PULSE = 10; // mx, my, startTime, duration, maxRadius, shape, r, g, b, intensity
export const MAX_GPU_AGGREGATES = 16384;
const FLOATS_PER_AGGREGATE = 8; // mx, my, worldRadius, softness, r_base, g_turb, b_crit, unused
const MAX_BACKBUFFER_WIDTH = 3840;
const MAX_BACKBUFFER_HEIGHT = 2160;

export type PulseShape = 0 | 1 | 2 | 3 | 4; // 0=ring, 1=diamond, 2=breach X, 3=triangle, 4=target lock

export interface HeatmapSplatPoint {
  mx: number;
  my: number;
  radius: number;
  softness: number;
  baseWeight: number;
  turbulenceWeight: number;
  criticalWeight: number;
}

export interface WebGLMapRendererOptions {
  mapScale?: number;
  yOffset?: number;
  preserveDrawingBuffer?: boolean;
}

export interface ReliefPreset {
  id: string;
  label: string;
  reliefStrength: number;
  contourStrength: number;
}

export const RELIEF_PRESETS: ReliefPreset[] = [
  { id: 'standard', label: 'RELIEF: STANDARD', reliefStrength: 1.05, contourStrength: 0.75 },
  { id: 'enhanced', label: 'RELIEF: SCULPTED', reliefStrength: 1.55, contourStrength: 1.15 },
  { id: 'contours', label: 'RELIEF: TOPOGRAPHIC', reliefStrength: 0.85, contourStrength: 1.85 },
];

export interface CablePreset {
  id: string;
  label: string;
  cableAlpha: number;
  landingAlpha: number;
}

export const CABLE_PRESETS: CablePreset[] = [
  { id: 'standard', label: 'CABLES: ON', cableAlpha: 0.24, landingAlpha: 0.48 },
  { id: 'bright', label: 'CABLES: HIGHLIGHT', cableAlpha: 0.42, landingAlpha: 0.72 },
  { id: 'off', label: 'CABLES: OFF', cableAlpha: 0.0, landingAlpha: 0.0 },
];

interface FBO {
  fb: WebGLFramebuffer;
  tex: WebGLTexture;
  width: number;
  height: number;
}

async function decodeImageBitmap(url: string): Promise<ImageBitmap> {
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Failed to fetch texture ${url}: HTTP ${resp.status}`);
  }
  const blob = await resp.blob();
  return createImageBitmap(blob, {
    colorSpaceConversion: 'none',
    premultiplyAlpha: 'none',
  });
}

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Failed to create WebGL2 shader');
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Shader compilation failed:\n${log}`);
  }
  return shader;
}

function linkProgram(gl: WebGL2RenderingContext, vertSrc: string, fragSrc: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const prog = gl.createProgram();
  if (!prog) throw new Error('Failed to create WebGL2 program');
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`Program link failed:\n${log}`);
  }
  return prog;
}

export class WebGLMapRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly canvas: HTMLCanvasElement;
  private readonly supportsHalfFloat: boolean;

  private readonly mapProg: WebGLProgram;
  private readonly cableProg: WebGLProgram;
  private readonly cableFlowProg: WebGLProgram;
  private readonly landingProg: WebGLProgram;
  private readonly pulseProg: WebGLProgram;
  private readonly heatAdvectProg: WebGLProgram;
  private readonly heatSplatProg: WebGLProgram;
  private readonly heatColorProg: WebGLProgram;
  private readonly blurProg: WebGLProgram;
  private readonly compositeProg: WebGLProgram;

  private readonly emptyVao: WebGLVertexArrayObject;
  private readonly pulseVao: WebGLVertexArrayObject;
  private readonly aggregateVao: WebGLVertexArrayObject;
  private readonly quadVbo: WebGLBuffer;
  private readonly instanceVbo: WebGLBuffer;
  private readonly aggregateVbo: WebGLBuffer;
  private aggregateCount = 0;

  private cableVao: WebGLVertexArrayObject | null = null;
  private cableVbo: WebGLBuffer | null = null;
  private cableFlowVao: WebGLVertexArrayObject | null = null;
  private cableFlowVbo: WebGLBuffer | null = null;
  private cableVertexCount = 0;

  private landingVao: WebGLVertexArrayObject | null = null;
  private landingVbo: WebGLBuffer | null = null;
  private landingPointCount = 0;

  private reliefTex: WebGLTexture | null = null;
  private reliefLoaded = false;
  private countryIdTex: WebGLTexture | null = null;
  private countryIdLoaded = false;
  private readonly alertOpacity = new Float32Array(256);
  private readonly targetAlertOpacity = new Float32Array(256);
  private alertsTransitioning = false;
  private countryPaletteTex: WebGLTexture | null = null;
  private cityIpsTex: WebGLTexture | null = null;
  private cityIpsLoaded = false;
  private cityIpsEnabled = true;
  private peeringCitiesTex: WebGLTexture | null = null;
  private peeringCitiesLoaded = false;
  private backboneMix = 0;
  private targetBackboneMix = 0;
  private readonly currentPalette = new Float32Array(256 * 4);
  private readonly targetPalette = new Float32Array(256 * 4);
  private readonly uploadPaletteBuf = new Uint8Array(256 * 4);
  private choroplethMix = 0;
  private targetChoroplethMix = 0;
  private paletteTransitioning = false;
  private lastRenderSec = 0;
  private disposed = false;

  private mapFbo: FBO | null = null;
  private pulseFbo: FBO | null = null;
  private heatFboA: FBO | null = null;
  private heatFboB: FBO | null = null;
  private heatNeedsWarmup = true;
  private heatSimTime = 0;
  private heatLastSec = -1;
  private bloomFboA: FBO | null = null;
  private bloomFboB: FBO | null = null;

  private width = 1920;
  private height = 1080;
  private dpr = 1;
  private camCx = 0;
  private camCy = 0;
  private camZoom = 1;
  private readonly mapScale: number;
  private readonly yOffset: number;
  private reliefPresetIdx = 0;
  private cablePresetIdx = 0;
  private solarEnabled = true;
  private sunDir: [number, number, number] = [0, 0, 1];
  private mapDirty = true;

  // Ring buffer for zero-GC GPU pulse uploads with dirty-range tracking
  private readonly pulseData = new Float32Array(MAX_GPU_PULSES * FLOATS_PER_PULSE);
  private writeCursor = 0;
  private highWaterMark = 0;
  private dirtyStart = 0;
  private dirtyCount = 0;
  private dirtyFull = false;
  private activeCountEstimate = 0;

  // Cached uniform locations
  private readonly mapLocs: Record<string, WebGLUniformLocation | null>;
  private readonly cableLocs: Record<string, WebGLUniformLocation | null>;
  private readonly cableFlowLocs: Record<string, WebGLUniformLocation | null>;
  private readonly landingLocs: Record<string, WebGLUniformLocation | null>;
  private readonly pulseLocs: Record<string, WebGLUniformLocation | null>;
  private readonly heatAdvectLocs: Record<string, WebGLUniformLocation | null>;
  private readonly heatSplatLocs: Record<string, WebGLUniformLocation | null>;
  private readonly heatColorLocs: Record<string, WebGLUniformLocation | null>;
  private readonly blurLocs: Record<string, WebGLUniformLocation | null>;
  private readonly compLocs: Record<string, WebGLUniformLocation | null>;

  constructor(canvas: HTMLCanvasElement, options: WebGLMapRendererOptions = {}) {
    this.canvas = canvas;
    this.mapScale = options.mapScale ?? 0.80;
    this.yOffset = options.yOffset ?? 0.13;
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: Boolean(options.preserveDrawingBuffer),
    });
    if (!gl) {
      throw new Error('WebGL2 is required for GPU-accelerated map rendering.');
    }
    this.gl = gl;
    this.supportsHalfFloat = Boolean(gl.getExtension('EXT_color_buffer_float'));

    this.mapProg = linkProgram(gl, FULLSCREEN_VERT, MAP_FRAG);
    this.cableProg = linkProgram(gl, CABLE_VERT, CABLE_FRAG);
    this.cableFlowProg = linkProgram(gl, CABLE_FLOW_VERT, CABLE_FLOW_FRAG);
    this.landingProg = linkProgram(gl, LANDING_VERT, LANDING_FRAG);
    this.pulseProg = linkProgram(gl, PULSE_VERT, PULSE_FRAG);
    this.heatAdvectProg = linkProgram(gl, FULLSCREEN_VERT, HEATMAP_ADVECT_FRAG);
    this.heatSplatProg = linkProgram(gl, HEATMAP_SPLAT_VERT, HEATMAP_SPLAT_FRAG);
    this.heatColorProg = linkProgram(gl, FULLSCREEN_VERT, HEATMAP_COLOR_FRAG);
    this.blurProg = linkProgram(gl, FULLSCREEN_VERT, BLUR_FRAG);
    this.compositeProg = linkProgram(gl, FULLSCREEN_VERT, COMPOSITE_FRAG);

    this.mapLocs = {
      u_reliefTex: gl.getUniformLocation(this.mapProg, 'u_reliefTex'),
      u_countryIdTex: gl.getUniformLocation(this.mapProg, 'u_countryIdTex'),
      u_alertOpacity: gl.getUniformLocation(this.mapProg, 'u_alertOpacity[0]'),
      u_hasCountryAlerts: gl.getUniformLocation(this.mapProg, 'u_hasCountryAlerts'),
      u_countryPaletteTex: gl.getUniformLocation(this.mapProg, 'u_countryPaletteTex'),
      u_choroplethMix: gl.getUniformLocation(this.mapProg, 'u_choroplethMix'),
      u_cityIpsTex: gl.getUniformLocation(this.mapProg, 'u_cityIpsTex'),
      u_cityIpsOpacity: gl.getUniformLocation(this.mapProg, 'u_cityIpsOpacity'),
      u_peeringCitiesTex: gl.getUniformLocation(this.mapProg, 'u_peeringCitiesTex'),
      u_backboneMix: gl.getUniformLocation(this.mapProg, 'u_backboneMix'),
      u_resolution: gl.getUniformLocation(this.mapProg, 'u_resolution'),
      u_camCenter: gl.getUniformLocation(this.mapProg, 'u_camCenter'),
      u_camZoom: gl.getUniformLocation(this.mapProg, 'u_camZoom'),
      u_mapScale: gl.getUniformLocation(this.mapProg, 'u_mapScale'),
      u_yOffset: gl.getUniformLocation(this.mapProg, 'u_yOffset'),
      u_reliefStrength: gl.getUniformLocation(this.mapProg, 'u_reliefStrength'),
      u_contourStrength: gl.getUniformLocation(this.mapProg, 'u_contourStrength'),
      u_sunDir: gl.getUniformLocation(this.mapProg, 'u_sunDir'),
      u_solarEnabled: gl.getUniformLocation(this.mapProg, 'u_solarEnabled'),
    };

    this.cableLocs = {
      u_resolution: gl.getUniformLocation(this.cableProg, 'u_resolution'),
      u_camCenter: gl.getUniformLocation(this.cableProg, 'u_camCenter'),
      u_camZoom: gl.getUniformLocation(this.cableProg, 'u_camZoom'),
      u_mapScale: gl.getUniformLocation(this.cableProg, 'u_mapScale'),
      u_yOffset: gl.getUniformLocation(this.cableProg, 'u_yOffset'),
      u_cableAlpha: gl.getUniformLocation(this.cableProg, 'u_cableAlpha'),
    };

    this.cableFlowLocs = {
      u_resolution: gl.getUniformLocation(this.cableFlowProg, 'u_resolution'),
      u_camCenter: gl.getUniformLocation(this.cableFlowProg, 'u_camCenter'),
      u_camZoom: gl.getUniformLocation(this.cableFlowProg, 'u_camZoom'),
      u_mapScale: gl.getUniformLocation(this.cableFlowProg, 'u_mapScale'),
      u_yOffset: gl.getUniformLocation(this.cableFlowProg, 'u_yOffset'),
      u_time: gl.getUniformLocation(this.cableFlowProg, 'u_time'),
      u_intensity: gl.getUniformLocation(this.cableFlowProg, 'u_intensity'),
    };

    this.landingLocs = {
      u_resolution: gl.getUniformLocation(this.landingProg, 'u_resolution'),
      u_camCenter: gl.getUniformLocation(this.landingProg, 'u_camCenter'),
      u_camZoom: gl.getUniformLocation(this.landingProg, 'u_camZoom'),
      u_mapScale: gl.getUniformLocation(this.landingProg, 'u_mapScale'),
      u_yOffset: gl.getUniformLocation(this.landingProg, 'u_yOffset'),
      u_pointSize: gl.getUniformLocation(this.landingProg, 'u_pointSize'),
      u_alpha: gl.getUniformLocation(this.landingProg, 'u_alpha'),
    };

    this.pulseLocs = {
      u_time: gl.getUniformLocation(this.pulseProg, 'u_time'),
      u_resolution: gl.getUniformLocation(this.pulseProg, 'u_resolution'),
      u_camCenter: gl.getUniformLocation(this.pulseProg, 'u_camCenter'),
      u_camZoom: gl.getUniformLocation(this.pulseProg, 'u_camZoom'),
      u_mapScale: gl.getUniformLocation(this.pulseProg, 'u_mapScale'),
      u_yOffset: gl.getUniformLocation(this.pulseProg, 'u_yOffset'),
      u_pulseAlpha: gl.getUniformLocation(this.pulseProg, 'u_pulseAlpha'),
    };

    this.heatAdvectLocs = {
      u_prevHeatTex: gl.getUniformLocation(this.heatAdvectProg, 'u_prevHeatTex'),
      u_resolution: gl.getUniformLocation(this.heatAdvectProg, 'u_resolution'),
      u_camCenter: gl.getUniformLocation(this.heatAdvectProg, 'u_camCenter'),
      u_camZoom: gl.getUniformLocation(this.heatAdvectProg, 'u_camZoom'),
      u_mapScale: gl.getUniformLocation(this.heatAdvectProg, 'u_mapScale'),
      u_yOffset: gl.getUniformLocation(this.heatAdvectProg, 'u_yOffset'),
      u_time: gl.getUniformLocation(this.heatAdvectProg, 'u_time'),
      u_dt: gl.getUniformLocation(this.heatAdvectProg, 'u_dt'),
      u_decay: gl.getUniformLocation(this.heatAdvectProg, 'u_decay'),
    };

    this.heatSplatLocs = {
      u_resolution: gl.getUniformLocation(this.heatSplatProg, 'u_resolution'),
      u_camCenter: gl.getUniformLocation(this.heatSplatProg, 'u_camCenter'),
      u_camZoom: gl.getUniformLocation(this.heatSplatProg, 'u_camZoom'),
      u_mapScale: gl.getUniformLocation(this.heatSplatProg, 'u_mapScale'),
      u_yOffset: gl.getUniformLocation(this.heatSplatProg, 'u_yOffset'),
      u_time: gl.getUniformLocation(this.heatSplatProg, 'u_time'),
      u_injectScale: gl.getUniformLocation(this.heatSplatProg, 'u_injectScale'),
    };

    this.heatColorLocs = {
      u_heatTex: gl.getUniformLocation(this.heatColorProg, 'u_heatTex'),
      u_resolution: gl.getUniformLocation(this.heatColorProg, 'u_resolution'),
      u_camCenter: gl.getUniformLocation(this.heatColorProg, 'u_camCenter'),
      u_camZoom: gl.getUniformLocation(this.heatColorProg, 'u_camZoom'),
      u_mapScale: gl.getUniformLocation(this.heatColorProg, 'u_mapScale'),
      u_yOffset: gl.getUniformLocation(this.heatColorProg, 'u_yOffset'),
      u_time: gl.getUniformLocation(this.heatColorProg, 'u_time'),
    };

    this.blurLocs = {
      u_tex: gl.getUniformLocation(this.blurProg, 'u_tex'),
      u_direction: gl.getUniformLocation(this.blurProg, 'u_direction'),
    };

    this.compLocs = {
      u_mapTex: gl.getUniformLocation(this.compositeProg, 'u_mapTex'),
      u_pulseTex: gl.getUniformLocation(this.compositeProg, 'u_pulseTex'),
      u_bloomTex: gl.getUniformLocation(this.compositeProg, 'u_bloomTex'),
      u_bloomIntensity: gl.getUniformLocation(this.compositeProg, 'u_bloomIntensity'),
      u_pulseDim: gl.getUniformLocation(this.compositeProg, 'u_pulseDim'),
    };

    // Empty VAO for fullscreen triangle passes
    const emptyVao = gl.createVertexArray();
    if (!emptyVao) throw new Error('Failed to create VAO');
    this.emptyVao = emptyVao;

    // Instanced quad VAO for pulses
    const pulseVao = gl.createVertexArray();
    if (!pulseVao) throw new Error('Failed to create pulse VAO');
    this.pulseVao = pulseVao;
    gl.bindVertexArray(pulseVao);

    const quadVerts = new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]);
    const quadVbo = gl.createBuffer();
    if (!quadVbo) throw new Error('Failed to create quad VBO');
    this.quadVbo = quadVbo;
    gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const instanceVbo = gl.createBuffer();
    if (!instanceVbo) throw new Error('Failed to create instance VBO');
    this.instanceVbo = instanceVbo;
    gl.bindBuffer(gl.ARRAY_BUFFER, instanceVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.pulseData.byteLength, gl.DYNAMIC_DRAW);

    const stride = FLOATS_PER_PULSE * 4;
    // location 1: a_pos (vec2)
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 0);
    gl.vertexAttribDivisor(1, 1);

    // location 2: a_timing (vec2)
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride, 8);
    gl.vertexAttribDivisor(2, 1);

    // location 3: a_params (vec2)
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 2, gl.FLOAT, false, stride, 16);
    gl.vertexAttribDivisor(3, 1);

    // location 4: a_color (vec4)
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 4, gl.FLOAT, false, stride, 24);
    gl.vertexAttribDivisor(4, 1);

    // Instanced quad VAO for aggregate snapshot activity field
    const aggregateVao = gl.createVertexArray();
    if (!aggregateVao) throw new Error('Failed to create aggregate VAO');
    this.aggregateVao = aggregateVao;
    gl.bindVertexArray(aggregateVao);

    gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const aggregateVbo = gl.createBuffer();
    if (!aggregateVbo) throw new Error('Failed to create aggregate VBO');
    this.aggregateVbo = aggregateVbo;
    gl.bindBuffer(gl.ARRAY_BUFFER, aggregateVbo);
    gl.bufferData(gl.ARRAY_BUFFER, 0, gl.DYNAMIC_DRAW);

    const aggStride = FLOATS_PER_AGGREGATE * 4;
    // location 1: a_pos (vec2)
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, aggStride, 0);
    gl.vertexAttribDivisor(1, 1);
    // location 2: a_params (vec2: worldRadius, style)
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, aggStride, 8);
    gl.vertexAttribDivisor(2, 1);
    // location 3: a_color (vec4: r, g, b, intensity)
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, aggStride, 16);
    gl.vertexAttribDivisor(3, 1);

    gl.bindVertexArray(null);

    // Create 1x1 fallback texture while earth-relief.png loads
    this.reliefTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.reliefTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([88, 0, 0, 255]),
    );

    // 1x1 fallback for country ID lookup texture (0 = ocean, R8 single channel)
    this.countryIdTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.countryIdTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.R8,
      1,
      1,
      0,
      gl.RED,
      gl.UNSIGNED_BYTE,
      new Uint8Array([0]),
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // 256x1 RGBA LUT texture mapping country ID (0..255) -> (r, g, b, alpha)
    this.countryPaletteTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.countryPaletteTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      256,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      this.uploadPaletteBuf,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // 1x1 fallback for rasterized city IP density layer (RG8 dual channel)
    this.cityIpsTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.cityIpsTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RG8,
      1,
      1,
      0,
      gl.RG,
      gl.UNSIGNED_BYTE,
      new Uint8Array([0, 0]),
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // 1x1 fallback for rasterized peering cities layer (RG8 dual channel)
    this.peeringCitiesTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.peeringCitiesTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RG8,
      1,
      1,
      0,
      gl.RG,
      gl.UNSIGNED_BYTE,
      new Uint8Array([0, 0]),
    );
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.updateSolarPosition(new Date());
  }

  public updateSolarPosition(now: Date): void {
    const startOfYear = Date.UTC(now.getUTCFullYear(), 0, 0);
    const dayOfYear = (now.getTime() - startOfYear) / 86_400_000;
    const declRad = ((-23.44 * Math.PI) / 180) * Math.cos(((2 * Math.PI) / 365) * (dayOfYear + 10));
    const utcHours =
      now.getUTCHours() + now.getUTCMinutes() / 60 + now.getUTCSeconds() / 3600;
    const subsolarLonRad = ((12 - utcHours) * 15 * Math.PI) / 180;
    const cosDecl = Math.cos(declRad);
    const nx = cosDecl * Math.cos(subsolarLonRad);
    const ny = Math.sin(declRad);
    const nz = cosDecl * Math.sin(subsolarLonRad);

    if (
      Math.abs(nx - this.sunDir[0]) > 1e-4 ||
      Math.abs(ny - this.sunDir[1]) > 1e-4 ||
      Math.abs(nz - this.sunDir[2]) > 1e-4
    ) {
      this.sunDir = [nx, ny, nz];
      if (this.solarEnabled) this.mapDirty = true;
    }
  }

  public setSolarEnabled(enabled: boolean): void {
    if (this.solarEnabled !== enabled) {
      this.solarEnabled = enabled;
      this.mapDirty = true;
    }
  }

  public toggleSolar(): boolean {
    this.solarEnabled = !this.solarEnabled;
    this.mapDirty = true;
    return this.solarEnabled;
  }

  public async loadElevationTexture(url: string): Promise<void> {
    const bitmap = await decodeImageBitmap(url);
    try {
      if (this.disposed || this.gl.isContextLost()) return;

      const gl = this.gl;
      gl.activeTexture(gl.TEXTURE0);
      if (!this.reliefTex) this.reliefTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.reliefTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      const anisoExt =
        gl.getExtension('EXT_texture_filter_anisotropic') ||
        gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
      if (anisoExt) {
        const maxAniso = gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number;
        gl.texParameterf(gl.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, maxAniso));
      }

      gl.bindTexture(gl.TEXTURE_2D, null);
      this.reliefLoaded = true;
      this.mapDirty = true;
    } finally {
      bitmap.close();
    }
  }

  public async loadCountryIdTexture(url: string): Promise<void> {
    const bitmap = await decodeImageBitmap(url);
    try {
      if (this.disposed || this.gl.isContextLost()) return;

      const gl = this.gl;
      gl.activeTexture(gl.TEXTURE1);
      if (!this.countryIdTex) this.countryIdTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.countryIdTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      // Single-channel R8 cuts 4096x2048 lookup VRAM by 75% (8.4MB vs 33.5MB)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, bitmap);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, null);
      this.countryIdLoaded = true;
      this.mapDirty = true;
    } finally {
      bitmap.close();
    }
  }

  public setAlertCountries(countries: Iterable<string>, immediate = false): void {
    const target = this.targetAlertOpacity;
    target.fill(0);
    for (const code of countries) {
      const id = COUNTRY_TO_ID[code];
      if (id) target[id] = 1;
    }
    this.alertsTransitioning = target.some((value, id) => value !== this.alertOpacity[id]);
    if (immediate && this.alertsTransitioning) {
      this.alertOpacity.set(target);
      this.alertsTransitioning = false;
      this.mapDirty = true;
    }
  }

  public async loadCityIpsTexture(url: string): Promise<void> {
    const bitmap = await decodeImageBitmap(url);
    try {
      if (this.disposed || this.gl.isContextLost()) return;

      const gl = this.gl;
      gl.activeTexture(gl.TEXTURE3);
      if (!this.cityIpsTex) this.cityIpsTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.cityIpsTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      // Dual-channel RG8 halves 4096x2048 mipmapped VRAM (22MB vs 45MB)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, gl.RG, gl.UNSIGNED_BYTE, bitmap);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      const anisoExt =
        gl.getExtension('EXT_texture_filter_anisotropic') ||
        gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
      if (anisoExt) {
        const maxAniso = gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number;
        gl.texParameterf(gl.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, maxAniso));
      }

      gl.bindTexture(gl.TEXTURE_2D, null);
      this.cityIpsLoaded = true;
      if (this.cityIpsEnabled) {
        this.mapDirty = true;
      }
    } finally {
      bitmap.close();
    }
  }

  public setCityIpsEnabled(enabled: boolean): void {
    if (this.cityIpsEnabled !== enabled) {
      this.cityIpsEnabled = enabled;
      this.mapDirty = true;
    }
  }

  public toggleCityIps(): boolean {
    this.cityIpsEnabled = !this.cityIpsEnabled;
    this.mapDirty = true;
    return this.cityIpsEnabled;
  }

  public async loadPeeringCitiesTexture(url: string): Promise<void> {
    const bitmap = await decodeImageBitmap(url);
    try {
      if (this.disposed || this.gl.isContextLost()) return;

      const gl = this.gl;
      gl.activeTexture(gl.TEXTURE4);
      if (!this.peeringCitiesTex) this.peeringCitiesTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.peeringCitiesTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      // Dual-channel RG8 halves 4096x2048 mipmapped VRAM (22MB vs 45MB)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, gl.RG, gl.UNSIGNED_BYTE, bitmap);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      const anisoExt =
        gl.getExtension('EXT_texture_filter_anisotropic') ||
        gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
      if (anisoExt) {
        const maxAniso = gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number;
        gl.texParameterf(gl.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, maxAniso));
      }

      gl.bindTexture(gl.TEXTURE_2D, null);
      this.peeringCitiesLoaded = true;
      if (this.backboneMix > 0 || this.targetBackboneMix > 0) {
        this.mapDirty = true;
      }
    } finally {
      bitmap.close();
    }
  }

  /**
   * Toggle Internet Backbone map mode (peering cities + highlighted cables + BGP pulses off).
   */
  public setBackboneMode(active: boolean, immediate = false): void {
    this.targetBackboneMix = active ? 1 : 0;
    if (immediate) {
      this.backboneMix = this.targetBackboneMix;
      this.mapDirty = true;
    }
  }

  /**
   * Set the target 256-entry RGBA choropleth LUT (pass null to return to Live Pulses mode).
   * Smoothly cross-fades mix & palette entries over ~0.9s with zero cost once settled.
   */
  public setChoroplethPalette(rgba256: Uint8Array | null, immediate = false): void {
    if (!rgba256) {
      this.targetChoroplethMix = 0;
      if (immediate) {
        this.choroplethMix = 0;
        this.paletteTransitioning = false;
        this.mapDirty = true;
      }
      return;
    }

    const wasOff = this.choroplethMix <= 0.002 && !this.paletteTransitioning;
    let changed = false;
    for (let i = 0; i < 256 * 4; i++) {
      const v = rgba256[i] ?? 0;
      if (this.targetPalette[i] !== v) {
        changed = true;
        this.targetPalette[i] = v;
      }
      if (wasOff || immediate) {
        this.currentPalette[i] = v;
        this.uploadPaletteBuf[i] = v;
      }
    }
    const mixChanged = this.targetChoroplethMix !== 1;
    this.targetChoroplethMix = 1;
    if (immediate) {
      this.choroplethMix = 1;
      this.paletteTransitioning = false;
      this.uploadPaletteTexture();
      this.mapDirty = true;
    } else if (wasOff) {
      this.uploadPaletteTexture();
      this.paletteTransitioning = false;
      this.mapDirty = true;
    } else if (changed || mixChanged) {
      this.paletteTransitioning = true;
    }
  }

  private uploadPaletteTexture(): void {
    if (this.disposed || this.gl.isContextLost() || !this.countryPaletteTex) return;
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.countryPaletteTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      256,
      1,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      this.uploadPaletteBuf,
    );
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  public async loadSubmarineCables(url: string): Promise<void> {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`Failed to fetch submarine cables: HTTP ${resp.status}`);
    const buf = await resp.arrayBuffer();
    if (this.disposed) return;

    const header = new Uint32Array(buf, 0, 3);
    if (header[0] !== 0x4c424143) {
      throw new Error('Invalid cables.bin magic header');
    }
    const segVertCount = header[1];
    const lpCount = header[2];

    const segFloatCount = segVertCount * 3;
    const segData = new Float32Array(buf, 12, segFloatCount);
    const lpData = new Float32Array(buf, 12 + segFloatCount * 4, lpCount * 2);

    const gl = this.gl;

    // Release any prior cable/landing GPU buffers before re-uploading
    if (this.cableVbo) gl.deleteBuffer(this.cableVbo);
    if (this.cableVao) gl.deleteVertexArray(this.cableVao);
    if (this.cableFlowVbo) gl.deleteBuffer(this.cableFlowVbo);
    if (this.cableFlowVao) gl.deleteVertexArray(this.cableFlowVao);
    if (this.landingVbo) gl.deleteBuffer(this.landingVbo);
    if (this.landingVao) gl.deleteVertexArray(this.landingVao);

    // Upload submarine cable segments VBO
    this.cableVao = gl.createVertexArray();
    this.cableVbo = gl.createBuffer();
    gl.bindVertexArray(this.cableVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cableVbo);
    gl.bufferData(gl.ARRAY_BUFFER, segData, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 12, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 12, 8);
    this.cableVertexCount = segVertCount;

    // Build animated cable-flow VBO (x, y, arcDist, signedPhase) for Backbone optical pulses
    const flowData = new Float32Array(segVertCount * 4);
    let polyIdx = 0;
    let arcDist = 0;
    let prevEndX = Number.NaN;
    let prevEndY = Number.NaN;
    let prevTint = Number.NaN;
    let curPhase = 1.0;

    for (let v = 0; v + 1 < segVertCount; v += 2) {
      const i0 = v * 3;
      const i1 = (v + 1) * 3;
      const x0 = segData[i0];
      const y0 = segData[i0 + 1];
      const tint0 = segData[i0 + 2];
      const x1 = segData[i1];
      const y1 = segData[i1 + 1];

      const continues =
        Math.abs(x0 - prevEndX) < 1e-4 &&
        Math.abs(y0 - prevEndY) < 1e-4 &&
        Math.abs(tint0 - prevTint) < 1e-4;
      if (!continues) {
        polyIdx++;
        arcDist = 0;
        const seed = Math.abs(Math.sin(polyIdx * 12.9898 + tint0 * 78.233) * 43758.5453) % 1;
        const dir = polyIdx % 2 === 0 ? 1 : -1;
        curPhase = dir * (1.0 + seed);
      }

      const segLen = Math.hypot(x1 - x0, y1 - y0);
      const d0 = arcDist;
      const d1 = arcDist + segLen;
      arcDist = d1;
      prevEndX = x1;
      prevEndY = y1;
      prevTint = tint0;

      const f0 = v * 4;
      flowData[f0] = x0;
      flowData[f0 + 1] = y0;
      flowData[f0 + 2] = d0;
      flowData[f0 + 3] = curPhase;

      const f1 = (v + 1) * 4;
      flowData[f1] = x1;
      flowData[f1 + 1] = y1;
      flowData[f1 + 2] = d1;
      flowData[f1 + 3] = curPhase;
    }

    this.cableFlowVao = gl.createVertexArray();
    this.cableFlowVbo = gl.createBuffer();
    gl.bindVertexArray(this.cableFlowVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cableFlowVbo);
    gl.bufferData(gl.ARRAY_BUFFER, flowData, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 16, 8);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 16, 12);

    // Upload coastal landing station points VBO
    this.landingVao = gl.createVertexArray();
    this.landingVbo = gl.createBuffer();
    gl.bindVertexArray(this.landingVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.landingVbo);
    gl.bufferData(gl.ARRAY_BUFFER, lpData, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    this.landingPointCount = lpCount;

    gl.bindVertexArray(null);
    this.mapDirty = true;
  }

  public isReliefLoaded(): boolean {
    return this.reliefLoaded;
  }

  public setCamera(cx: number, cy: number, zoom: number): void {
    if (
      Math.abs(cx - this.camCx) > 1e-6 ||
      Math.abs(cy - this.camCy) > 1e-6 ||
      Math.abs(zoom - this.camZoom) > 1e-6
    ) {
      this.camCx = cx;
      this.camCy = cy;
      this.camZoom = zoom;
      this.mapDirty = true;
    }
  }

  public cycleReliefPreset(): ReliefPreset {
    this.reliefPresetIdx = (this.reliefPresetIdx + 1) % RELIEF_PRESETS.length;
    this.mapDirty = true;
    return RELIEF_PRESETS[this.reliefPresetIdx];
  }

  public cycleCablePreset(): CablePreset {
    this.cablePresetIdx = (this.cablePresetIdx + 1) % CABLE_PRESETS.length;
    this.mapDirty = true;
    return CABLE_PRESETS[this.cablePresetIdx];
  }

  public getReliefPreset(): ReliefPreset {
    return RELIEF_PRESETS[this.reliefPresetIdx];
  }

  public getMapScale(): number {
    return this.mapScale;
  }

  public getYOffset(): number {
    return this.yOffset;
  }

  public setHeatmapSplats(points: HeatmapSplatPoint[]): void {
    if (this.disposed || this.gl.isContextLost()) return;
    const count = Math.min(points.length, MAX_GPU_AGGREGATES);
    const data = new Float32Array(count * FLOATS_PER_AGGREGATE);
    for (let i = 0; i < count; i++) {
      const p = points[i];
      const base = i * FLOATS_PER_AGGREGATE;
      data[base] = p.mx;
      data[base + 1] = p.my;
      data[base + 2] = p.radius;
      data[base + 3] = p.softness;
      data[base + 4] = p.baseWeight;
      data[base + 5] = p.turbulenceWeight;
      data[base + 6] = p.criticalWeight;
      data[base + 7] = 0;
    }
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.aggregateVbo);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.aggregateCount = count;
  }

  public resetHeatmapField(): void {
    this.heatNeedsWarmup = true;
    this.heatLastSec = -1;
  }

  public addPulse(
    mx: number,
    my: number,
    startTimeSec: number,
    durationSec: number,
    maxRadiusNorm: number,
    shape: PulseShape,
    r: number,
    g: number,
    b: number,
    intensity: number,
  ): void {
    const idx = this.writeCursor;
    const base = idx * FLOATS_PER_PULSE;
    this.pulseData[base] = mx;
    this.pulseData[base + 1] = my;
    this.pulseData[base + 2] = startTimeSec;
    this.pulseData[base + 3] = durationSec;
    this.pulseData[base + 4] = maxRadiusNorm;
    this.pulseData[base + 5] = shape;
    this.pulseData[base + 6] = r;
    this.pulseData[base + 7] = g;
    this.pulseData[base + 8] = b;
    this.pulseData[base + 9] = intensity;

    if (!this.dirtyFull) {
      if (this.dirtyCount === 0) {
        this.dirtyStart = idx;
        this.dirtyCount = 1;
      } else if (this.dirtyCount < MAX_GPU_PULSES) {
        this.dirtyCount++;
      } else {
        this.dirtyFull = true;
      }
    }

    this.writeCursor = (idx + 1) % MAX_GPU_PULSES;
    if (this.highWaterMark < MAX_GPU_PULSES) {
      this.highWaterMark++;
    }
    this.activeCountEstimate++;
  }

  public clearPulses(): void {
    this.pulseData.fill(0);
    this.writeCursor = 0;
    this.highWaterMark = 0;
    this.dirtyStart = 0;
    this.dirtyCount = 0;
    this.dirtyFull = true;
    this.activeCountEstimate = 0;
  }

  public getActiveCountEstimate(): number {
    return this.activeCountEstimate;
  }

  public resize(cssWidth: number, cssHeight: number, dpr = window.devicePixelRatio || 1): void {
    if (this.disposed || this.gl.isContextLost()) return;
    const clampedDpr = Math.min(Math.max(dpr, 1), 2);
    let w = Math.max(1, Math.round(cssWidth * clampedDpr));
    let h = Math.max(1, Math.round(cssHeight * clampedDpr));
    let effectiveDpr = clampedDpr;

    if (w > MAX_BACKBUFFER_WIDTH || h > MAX_BACKBUFFER_HEIGHT) {
      const scale = Math.min(MAX_BACKBUFFER_WIDTH / w, MAX_BACKBUFFER_HEIGHT / h);
      w = Math.max(1, Math.round(w * scale));
      h = Math.max(1, Math.round(h * scale));
      effectiveDpr = Math.max(1, clampedDpr * scale);
    }

    if (w === this.width && h === this.height && this.mapFbo !== null) {
      return;
    }

    this.width = w;
    this.height = h;
    this.dpr = effectiveDpr;
    this.canvas.width = w;
    this.canvas.height = h;

    this.destroyFbos();
    this.mapFbo = this.createFbo(w, h, false);
    // Half-res HDR pulse FBO above 1080p cuts pulse VRAM (66 MB -> 16.5 MB at 4K) and
    // Pass 2/3 overdraw & texture bandwidth by 4x while keeping mapFbo and HUD at native 4K.
    const pw = w > 1920 ? Math.max(1, Math.floor(w / 2)) : w;
    const ph = w > 1920 ? Math.max(1, Math.floor(h / 2)) : h;
    this.pulseFbo = this.createFbo(pw, ph, this.supportsHalfFloat);
    // Quarter-res bloom cuts bloom VRAM and fragment fill-rate by 75% while preserving wide glow
    const bw = Math.max(1, Math.floor(w / 4));
    const bh = Math.max(1, Math.floor(h / 4));
    this.bloomFboA = this.createFbo(bw, bh, this.supportsHalfFloat);
    this.bloomFboB = this.createFbo(bw, bh, this.supportsHalfFloat);
    this.mapDirty = true;
  }

  private createFbo(width: number, height: number, hdr: boolean): FBO {
    const gl = this.gl;
    const tex = gl.createTexture();
    const fb = gl.createFramebuffer();
    if (!tex || !fb) throw new Error('Failed to create FBO resources');

    gl.bindTexture(gl.TEXTURE_2D, tex);
    const internalFormat = hdr ? gl.RGBA16F : gl.RGBA8;
    const type = hdr ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, gl.RGBA, type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    return { fb, tex, width, height };
  }

  private destroyFbos(): void {
    const gl = this.gl;
    for (const fbo of [
      this.mapFbo,
      this.pulseFbo,
      this.heatFboA,
      this.heatFboB,
      this.bloomFboA,
      this.bloomFboB,
    ]) {
      if (fbo) {
        gl.deleteFramebuffer(fbo.fb);
        gl.deleteTexture(fbo.tex);
      }
    }
    this.mapFbo = null;
    this.pulseFbo = null;
    this.heatFboA = null;
    this.heatFboB = null;
    this.heatNeedsWarmup = true;
    this.heatLastSec = -1;
    this.bloomFboA = null;
    this.bloomFboB = null;
  }

  public render(nowSec: number): void {
    if (this.disposed || this.gl.isContextLost()) return;
    const gl = this.gl;
    if (!this.mapFbo || !this.pulseFbo || !this.bloomFboA || !this.bloomFboB) {
      this.resize(this.canvas.clientWidth || 1920, this.canvas.clientHeight || 1080);
    }
    const mapFbo = this.mapFbo!;
    const pulseFbo = this.pulseFbo!;
    const bloomA = this.bloomFboA!;
    const bloomB = this.bloomFboB!;

    // Smoothly step choropleth cross-fade & palette morph when active
    const dt =
      this.lastRenderSec > 0 ? Math.min(0.1, Math.max(0.001, nowSec - this.lastRenderSec)) : 0.016;
    this.lastRenderSec = nowSec;
    const step = Math.min(1, dt * 2.4);

    if (this.alertsTransitioning) {
      this.alertsTransitioning = false;
      const delta = dt / 0.45;
      for (let id = 1; id < this.alertOpacity.length; id++) {
        const diff = this.targetAlertOpacity[id] - this.alertOpacity[id];
        if (!diff) continue;
        this.alertOpacity[id] += Math.max(-delta, Math.min(delta, diff));
        if (Math.abs(diff) > delta) this.alertsTransitioning = true;
      }
      this.mapDirty = true;
    }

    if (Math.abs(this.targetChoroplethMix - this.choroplethMix) > 0.002) {
      this.choroplethMix += (this.targetChoroplethMix - this.choroplethMix) * step;
      if (Math.abs(this.targetChoroplethMix - this.choroplethMix) <= 0.003) {
        this.choroplethMix = this.targetChoroplethMix;
      }
      this.mapDirty = true;
    }

    if (Math.abs(this.targetBackboneMix - this.backboneMix) > 0.002) {
      this.backboneMix += (this.targetBackboneMix - this.backboneMix) * step;
      if (Math.abs(this.targetBackboneMix - this.backboneMix) <= 0.003) {
        this.backboneMix = this.targetBackboneMix;
      }
      this.mapDirty = true;
    }

    if (this.paletteTransitioning) {
      let maxDiff = 0;
      for (let i = 0; i < 256 * 4; i++) {
        const diff = this.targetPalette[i] - this.currentPalette[i];
        const absDiff = Math.abs(diff);
        if (absDiff > maxDiff) maxDiff = absDiff;
        const next = absDiff < 0.8 ? this.targetPalette[i] : this.currentPalette[i] + diff * step;
        this.currentPalette[i] = next;
        this.uploadPaletteBuf[i] = Math.max(0, Math.min(255, Math.round(next)));
      }
      this.uploadPaletteTexture();
      this.mapDirty = true;
      if (maxDiff < 0.8) {
        this.paletteTransitioning = false;
      }
    }

    // Pass 1: Render elevation & bathymetry Mollweide map only when camera/viewport/preset/lens changes
    const activeBackboneMix = this.backboneMix;
    if (this.mapDirty) {
      const preset = RELIEF_PRESETS[this.reliefPresetIdx];
      const activeMix = this.countryIdLoaded ? this.choroplethMix : 0;
      gl.bindFramebuffer(gl.FRAMEBUFFER, mapFbo.fb);
      gl.viewport(0, 0, mapFbo.width, mapFbo.height);
      gl.disable(gl.BLEND);
      gl.useProgram(this.mapProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.reliefTex);
      gl.uniform1i(this.mapLocs.u_reliefTex, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.countryIdTex);
      gl.uniform1i(this.mapLocs.u_countryIdTex, 1);
      const hasAlerts = this.countryIdLoaded && this.alertOpacity.some(value => value > 0);
      gl.uniform1i(this.mapLocs.u_hasCountryAlerts, hasAlerts ? 1 : 0);
      if (hasAlerts) gl.uniform4fv(this.mapLocs.u_alertOpacity, this.alertOpacity);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.countryPaletteTex);
      gl.uniform1i(this.mapLocs.u_countryPaletteTex, 2);
      gl.uniform1f(this.mapLocs.u_choroplethMix, activeMix);
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.cityIpsTex);
      gl.uniform1i(this.mapLocs.u_cityIpsTex, 3);
      gl.uniform1f(
        this.mapLocs.u_cityIpsOpacity,
        this.cityIpsEnabled && this.cityIpsLoaded ? 1.0 : 0.0,
      );
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, this.peeringCitiesTex);
      gl.uniform1i(this.mapLocs.u_peeringCitiesTex, 4);
      gl.uniform1f(
        this.mapLocs.u_backboneMix,
        this.peeringCitiesLoaded ? activeBackboneMix : 0.0,
      );
      gl.uniform2f(this.mapLocs.u_resolution, mapFbo.width, mapFbo.height);
      gl.uniform2f(this.mapLocs.u_camCenter, this.camCx, this.camCy);
      gl.uniform1f(this.mapLocs.u_camZoom, this.camZoom);
      gl.uniform1f(this.mapLocs.u_mapScale, this.mapScale);
      gl.uniform1f(this.mapLocs.u_yOffset, this.yOffset);
      gl.uniform1f(this.mapLocs.u_reliefStrength, preset.reliefStrength);
      gl.uniform1f(this.mapLocs.u_contourStrength, preset.contourStrength);
      gl.uniform3f(this.mapLocs.u_sunDir, this.sunDir[0], this.sunDir[1], this.sunDir[2]);
      gl.uniform1f(this.mapLocs.u_solarEnabled, this.solarEnabled ? 1.0 : 0.0);
      gl.bindVertexArray(this.emptyVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Pass 1b & 1c: Composite GPU submarine cables & coastal landing stations into cached mapFbo
      const cablePreset = CABLE_PRESETS[this.cablePresetIdx];
      const effectiveCableAlpha =
        cablePreset.cableAlpha + (0.42 - cablePreset.cableAlpha) * activeBackboneMix;
      const effectiveLandingAlpha =
        cablePreset.landingAlpha + (0.62 - cablePreset.landingAlpha) * activeBackboneMix;
      if (effectiveCableAlpha > 0 && this.cableVao && this.cableVertexCount > 0) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        gl.useProgram(this.cableProg);
        gl.uniform2f(this.cableLocs.u_resolution, mapFbo.width, mapFbo.height);
        gl.uniform2f(this.cableLocs.u_camCenter, this.camCx, this.camCy);
        gl.uniform1f(this.cableLocs.u_camZoom, this.camZoom);
        gl.uniform1f(this.cableLocs.u_mapScale, this.mapScale);
        gl.uniform1f(this.cableLocs.u_yOffset, this.yOffset);
        gl.uniform1f(this.cableLocs.u_cableAlpha, effectiveCableAlpha);
        gl.bindVertexArray(this.cableVao);
        gl.drawArrays(gl.LINES, 0, this.cableVertexCount);

        if (effectiveLandingAlpha > 0 && this.landingVao && this.landingPointCount > 0) {
          gl.useProgram(this.landingProg);
          gl.uniform2f(this.landingLocs.u_resolution, mapFbo.width, mapFbo.height);
          gl.uniform2f(this.landingLocs.u_camCenter, this.camCx, this.camCy);
          gl.uniform1f(this.landingLocs.u_camZoom, this.camZoom);
          gl.uniform1f(this.landingLocs.u_mapScale, this.mapScale);
          gl.uniform1f(this.landingLocs.u_yOffset, this.yOffset);
          gl.uniform1f(this.landingLocs.u_pointSize, (3.0 + 0.5 * activeBackboneMix) * this.dpr);
          gl.uniform1f(this.landingLocs.u_alpha, effectiveLandingAlpha);
          gl.bindVertexArray(this.landingVao);
          gl.drawArrays(gl.POINTS, 0, this.landingPointCount);
        }
        gl.disable(gl.BLEND);
      }

      this.mapDirty = false;
      if (this.reliefLoaded && this.countryIdLoaded) {
        (window as unknown as { __livemapMapReady?: boolean }).__livemapMapReady = true;
      }
    }

    // Pass 2: Render BGP pulses (Live mode) or animated submarine cable pulses (Backbone mode) into pulseFbo
    const activeChoroMix = this.countryIdLoaded ? this.choroplethMix : 0;
    const bgpPulseAlpha = (1.0 - activeChoroMix) * (1.0 - activeBackboneMix);

    gl.bindFramebuffer(gl.FRAMEBUFFER, pulseFbo.fb);
    gl.viewport(0, 0, pulseFbo.width, pulseFbo.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (this.highWaterMark > 0 && bgpPulseAlpha > 0.002) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(this.pulseProg);
      gl.uniform1f(this.pulseLocs.u_time, nowSec);
      gl.uniform2f(this.pulseLocs.u_resolution, pulseFbo.width, pulseFbo.height);
      gl.uniform2f(this.pulseLocs.u_camCenter, this.camCx, this.camCy);
      gl.uniform1f(this.pulseLocs.u_camZoom, this.camZoom);
      gl.uniform1f(this.pulseLocs.u_mapScale, this.mapScale);
      gl.uniform1f(this.pulseLocs.u_yOffset, this.yOffset);
      gl.uniform1f(this.pulseLocs.u_pulseAlpha, bgpPulseAlpha);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceVbo);
      if (this.dirtyFull) {
        gl.bufferSubData(
          gl.ARRAY_BUFFER,
          0,
          this.pulseData.subarray(0, this.highWaterMark * FLOATS_PER_PULSE),
        );
        this.dirtyFull = false;
        this.dirtyCount = 0;
      } else if (this.dirtyCount > 0) {
        const end = this.dirtyStart + this.dirtyCount;
        if (end <= MAX_GPU_PULSES) {
          gl.bufferSubData(
            gl.ARRAY_BUFFER,
            this.dirtyStart * FLOATS_PER_PULSE * 4,
            this.pulseData.subarray(this.dirtyStart * FLOATS_PER_PULSE, end * FLOATS_PER_PULSE),
          );
        } else {
          const firstCount = MAX_GPU_PULSES - this.dirtyStart;
          const wrapCount = this.dirtyCount - firstCount;
          gl.bufferSubData(
            gl.ARRAY_BUFFER,
            this.dirtyStart * FLOATS_PER_PULSE * 4,
            this.pulseData.subarray(
              this.dirtyStart * FLOATS_PER_PULSE,
              MAX_GPU_PULSES * FLOATS_PER_PULSE,
            ),
          );
          if (wrapCount > 0) {
            gl.bufferSubData(
              gl.ARRAY_BUFFER,
              0,
              this.pulseData.subarray(0, wrapCount * FLOATS_PER_PULSE),
            );
          }
        }
        this.dirtyCount = 0;
      }
      gl.bindVertexArray(this.pulseVao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.highWaterMark);
    }

    // Pass 2b: Animated light packets streaming along submarine cables when Backbone mode is active
    if (activeBackboneMix > 0.005 && this.cableFlowVao && this.cableVertexCount > 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(this.cableFlowProg);
      gl.uniform2f(this.cableFlowLocs.u_resolution, pulseFbo.width, pulseFbo.height);
      gl.uniform2f(this.cableFlowLocs.u_camCenter, this.camCx, this.camCy);
      gl.uniform1f(this.cableFlowLocs.u_camZoom, this.camZoom);
      gl.uniform1f(this.cableFlowLocs.u_mapScale, this.mapScale);
      gl.uniform1f(this.cableFlowLocs.u_yOffset, this.yOffset);
      gl.uniform1f(this.cableFlowLocs.u_time, nowSec);
      gl.uniform1f(this.cableFlowLocs.u_intensity, activeBackboneMix);
      gl.bindVertexArray(this.cableFlowVao);
      gl.drawArrays(gl.LINES, 0, this.cableVertexCount);
    }

    // Pass 2c & 2d: Living GPU Fluid-Fire Thermal Simulation (Snapshot / Timelapse Mode)
    // Ping-pong HDR FBOs preserve exact viewport aspect ratio (capped within 1920x1080) so heat locks pixel-exact onto cities
    if (this.aggregateCount > 0) {
      const heatScale = Math.min(1, 1920 / Math.max(1, pulseFbo.width), 1080 / Math.max(1, pulseFbo.height));
      const hw = Math.max(1, Math.round(pulseFbo.width * heatScale));
      const hh = Math.max(1, Math.round(pulseFbo.height * heatScale));
      if (!this.heatFboA || !this.heatFboB || this.heatFboA.width !== hw || this.heatFboA.height !== hh) {
        if (this.heatFboA) {
          gl.deleteFramebuffer(this.heatFboA.fb);
          gl.deleteTexture(this.heatFboA.tex);
        }
        if (this.heatFboB) {
          gl.deleteFramebuffer(this.heatFboB.fb);
          gl.deleteTexture(this.heatFboB.tex);
        }
        this.heatFboA = this.createFbo(hw, hh, this.supportsHalfFloat);
        this.heatFboB = this.createFbo(hw, hh, this.supportsHalfFloat);
        this.heatNeedsWarmup = true;
      }

      // Per-channel thermal decay constants (seconds): base fluid, flame turbulence, critical ember, slow wake
      const tauR = 0.48;
      const tauG = 0.38;
      const tauB = 0.58;
      const tauA = 1.25;

      const runFluidStep = (stepDt: number) => {
        const src = this.heatFboA!;
        const dst = this.heatFboB!;
        this.heatSimTime += stepDt;

        const decR = Math.exp(-stepDt / tauR);
        const decG = Math.exp(-stepDt / tauG);
        const decB = Math.exp(-stepDt / tauB);
        const decA = Math.exp(-stepDt / tauA);

        // 2c-1: Curl-noise fluid advection + 5-tap thermal diffusion + cooling (src -> dst)
        gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
        gl.viewport(0, 0, dst.width, dst.height);
        gl.disable(gl.BLEND);
        gl.useProgram(this.heatAdvectProg);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, src.tex);
        gl.uniform1i(this.heatAdvectLocs.u_prevHeatTex, 0);
        gl.uniform2f(this.heatAdvectLocs.u_resolution, dst.width, dst.height);
        gl.uniform2f(this.heatAdvectLocs.u_camCenter, this.camCx, this.camCy);
        gl.uniform1f(this.heatAdvectLocs.u_camZoom, this.camZoom);
        gl.uniform1f(this.heatAdvectLocs.u_mapScale, this.mapScale);
        gl.uniform1f(this.heatAdvectLocs.u_yOffset, this.yOffset);
        gl.uniform1f(this.heatAdvectLocs.u_time, this.heatSimTime);
        gl.uniform1f(this.heatAdvectLocs.u_dt, stepDt);
        gl.uniform4f(this.heatAdvectLocs.u_decay, decR, decG, decB, decA);
        gl.bindVertexArray(this.emptyVao);
        gl.drawArrays(gl.TRIANGLES, 0, 3);

        // 2c-2: Additive organic heat source injection scaled by (1 - decay) for framerate-invariant brightness
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        gl.useProgram(this.heatSplatProg);
        gl.uniform2f(this.heatSplatLocs.u_resolution, dst.width, dst.height);
        gl.uniform2f(this.heatSplatLocs.u_camCenter, this.camCx, this.camCy);
        gl.uniform1f(this.heatSplatLocs.u_camZoom, this.camZoom);
        gl.uniform1f(this.heatSplatLocs.u_mapScale, this.mapScale);
        gl.uniform1f(this.heatSplatLocs.u_yOffset, this.yOffset);
        gl.uniform1f(this.heatSplatLocs.u_time, this.heatSimTime);
        gl.uniform3f(this.heatSplatLocs.u_injectScale, 1.0 - decR, 1.0 - decG, 1.0 - decB);
        gl.bindVertexArray(this.aggregateVao);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.aggregateCount);

        // Swap ping-pong buffers so heatFboA always holds the latest simulated field
        this.heatFboA = dst;
        this.heatFboB = src;
      };

      if (this.heatNeedsWarmup) {
        // Clear both buffers and run quick warm-up steps so initial / snapshot frames look settled & swirling
        for (const fbo of [this.heatFboA, this.heatFboB]) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, fbo.fb);
          gl.viewport(0, 0, fbo.width, fbo.height);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
        }
        for (let stepIdx = 0; stepIdx < 12; stepIdx++) {
          runFluidStep(0.075);
        }
        this.heatNeedsWarmup = false;
        this.heatLastSec = nowSec;
      } else if (nowSec > this.heatLastSec) {
        const simDt =
          this.heatLastSec >= 0
            ? Math.min(0.05, Math.max(0.004, nowSec - this.heatLastSec))
            : 0.016;
        runFluidStep(simDt);
        this.heatLastSec = nowSec;
      }

      // 2d: Full-res fluid-fire blackbody shading into pulseFbo
      gl.bindFramebuffer(gl.FRAMEBUFFER, pulseFbo.fb);
      gl.viewport(0, 0, pulseFbo.width, pulseFbo.height);
      gl.disable(gl.BLEND);
      gl.useProgram(this.heatColorProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.heatFboA.tex);
      gl.uniform1i(this.heatColorLocs.u_heatTex, 0);
      gl.uniform2f(this.heatColorLocs.u_resolution, pulseFbo.width, pulseFbo.height);
      gl.uniform2f(this.heatColorLocs.u_camCenter, this.camCx, this.camCy);
      gl.uniform1f(this.heatColorLocs.u_camZoom, this.camZoom);
      gl.uniform1f(this.heatColorLocs.u_mapScale, this.mapScale);
      gl.uniform1f(this.heatColorLocs.u_yOffset, this.yOffset);
      gl.uniform1f(this.heatColorLocs.u_time, this.heatSimTime);
      gl.bindVertexArray(this.emptyVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // Pass 3: Single separable quarter-res Gaussian bloom (Horizontal -> bloomA, Vertical -> bloomB)
    gl.disable(gl.BLEND);
    gl.useProgram(this.blurProg);
    gl.bindVertexArray(this.emptyVao);

    // 3a: Horizontal blur (pulseFbo -> bloomA)
    gl.bindFramebuffer(gl.FRAMEBUFFER, bloomA.fb);
    gl.viewport(0, 0, bloomA.width, bloomA.height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, pulseFbo.tex);
    gl.uniform1i(this.blurLocs.u_tex, 0);
    gl.uniform2f(this.blurLocs.u_direction, 1.35 / bloomA.width, 0.0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 3b: Vertical blur (bloomA -> bloomB)
    gl.bindFramebuffer(gl.FRAMEBUFFER, bloomB.fb);
    gl.viewport(0, 0, bloomB.width, bloomB.height);
    gl.bindTexture(gl.TEXTURE_2D, bloomA.tex);
    gl.uniform2f(this.blurLocs.u_direction, 0.0, 1.35 / bloomB.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Pass 4: Composite Map + Sharp Pulses + Bloom onto default screen framebuffer
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(this.compositeProg);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, mapFbo.tex);
    gl.uniform1i(this.compLocs.u_mapTex, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, pulseFbo.tex);
    gl.uniform1i(this.compLocs.u_pulseTex, 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, bloomB.tex);
    gl.uniform1i(this.compLocs.u_bloomTex, 2);

    gl.uniform1f(this.compLocs.u_bloomIntensity, this.aggregateCount > 0 ? 0.13 : 0.58);
    // BGP pulses are faded to 0 in Pass 2 on choropleths/backbone; cable flow pulses pass through at full bloom
    gl.uniform1f(this.compLocs.u_pulseDim, 1.0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    this.destroyFbos();
    if (this.reliefTex) {
      gl.deleteTexture(this.reliefTex);
      this.reliefTex = null;
    }
    if (this.countryIdTex) {
      gl.deleteTexture(this.countryIdTex);
      this.countryIdTex = null;
    }
    if (this.countryPaletteTex) {
      gl.deleteTexture(this.countryPaletteTex);
      this.countryPaletteTex = null;
    }
    if (this.cityIpsTex) {
      gl.deleteTexture(this.cityIpsTex);
      this.cityIpsTex = null;
    }
    if (this.peeringCitiesTex) {
      gl.deleteTexture(this.peeringCitiesTex);
      this.peeringCitiesTex = null;
    }
    gl.deleteBuffer(this.quadVbo);
    gl.deleteBuffer(this.instanceVbo);
    gl.deleteBuffer(this.aggregateVbo);
    gl.deleteVertexArray(this.pulseVao);
    gl.deleteVertexArray(this.aggregateVao);
    gl.deleteVertexArray(this.emptyVao);
    if (this.cableVbo) gl.deleteBuffer(this.cableVbo);
    if (this.cableVao) gl.deleteVertexArray(this.cableVao);
    if (this.cableFlowVbo) gl.deleteBuffer(this.cableFlowVbo);
    if (this.cableFlowVao) gl.deleteVertexArray(this.cableFlowVao);
    if (this.landingVbo) gl.deleteBuffer(this.landingVbo);
    if (this.landingVao) gl.deleteVertexArray(this.landingVao);
    gl.deleteProgram(this.mapProg);
    gl.deleteProgram(this.cableProg);
    gl.deleteProgram(this.cableFlowProg);
    gl.deleteProgram(this.landingProg);
    gl.deleteProgram(this.pulseProg);
    gl.deleteProgram(this.heatAdvectProg);
    gl.deleteProgram(this.heatSplatProg);
    gl.deleteProgram(this.heatColorProg);
    gl.deleteProgram(this.blurProg);
    gl.deleteProgram(this.compositeProg);
  }
}
