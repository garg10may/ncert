import { bundleThickness, curlProfile } from "./page-curl";

const COLUMNS = 96;
const ROWS = 24;
const STRIDE = 8;
const FACE_SIZE = (COLUMNS + 1) * (ROWS + 1);

// Reuse a deterministic noise tile across turns. Sampling at several
// scales in paper coordinates keeps the fibres attached to the print.
const TILE = 256;
let grain: Uint8Array | undefined;
function grainTile() {
  if (!grain) {
    let seed = 817;
    grain = new Uint8Array(TILE * TILE);
    for (let i = 0; i < grain.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      grain[i] = seed >>> 24;
    }
  }
  return grain;
}

/** Draw actual curved geometry, with separate PDF textures on the two sides. */
export function createPageCurl(canvas: HTMLCanvasElement, shadow: HTMLCanvasElement, options: {
  width: number; height: number; foot: number; forward: boolean; bottom: boolean; sheets: number; darkPaper: boolean;
  front: HTMLCanvasElement; back: HTMLCanvasElement;
}) {
  // During a held drag there can be a long pause between draws. Keep the
  // last frame intact for browser repaints. Only the space outside is clear.
  const gl = canvas.getContext("webgl", { alpha: true, antialias: true, preserveDrawingBuffer: true });
  if (!gl) return null;
  const resources: (() => void)[] = [];
  try {
    const shader = (type: number, source: string) => {
      const result = gl.createShader(type);
      if (!result) throw new Error("Unable to allocate page shader");
      resources.push(() => gl.deleteShader(result));
      gl.shaderSource(result, source);
      gl.compileShader(result);
      if (!gl.getShaderParameter(result, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(result) || "Page shader failed");
      return result;
    };
    const vertex = shader(gl.VERTEX_SHADER, `
      attribute vec3 position;
      attribute vec2 uv;
      attribute float bend;
      attribute float shade;
      attribute float depth;
      varying float across;
      varying float occlusion;
      varying vec2 texCoord;
      varying float angle;
      void main() { gl_Position = vec4(position, 1.0); texCoord = uv; angle = bend; occlusion = shade; across = depth; }
    `);
    const fragment = shader(gl.FRAGMENT_SHADER, `
      precision mediump float;
      uniform sampler2D front;
      uniform sampler2D back;
      uniform bool darkPaper;
      uniform float lift;
      uniform bool cutEdge;
      uniform sampler2D grain;
      uniform vec2 paperSize;
      uniform float sheets;
      varying float across;
      varying float occlusion;
      varying vec2 texCoord;
      varying float angle;
      float noiseAt(vec2 position) {
        return texture2D(grain, position / ${TILE}.0).r - .5;
      }
      void main() {
        vec2 paper = texCoord * paperSize;
        if (cutEdge) {
          // Resolve clusters of fibres along the cut, since a single leaf
          // is thinner than one pixel. Slight variations break up long seams.
          float along = paper.x + paper.y;
          float band = across * min(22.0, .24 * sheets);
          float fibre = noiseAt(vec2(along * .72, band));
          float layers = noiseAt(vec2(along * .009, band + .18 * fibre));
          float rim = pow(abs(2.0 * across - 1.0), 3.0);
          vec3 stock = darkPaper ? vec3(.28,.27,.25) : vec3(.95,.92,.86);
          float light = .9 + .05 * sin(angle) + .11 * rim + .24 * layers + .12 * fibre;
          gl_FragColor = vec4(stock * light, 1.0);
          return;
        }
        vec3 color = gl_FrontFacing ? texture2D(front, texCoord).rgb : texture2D(back, vec2(1.0-texCoord.x, texCoord.y)).rgb;
        if (darkPaper) {
          vec3 inverted = vec3(.9) - .8 * color;
          color = clamp(vec3(dot(inverted, vec3(-.574,1.43,.144)), dot(inverted,vec3(.426,.43,.144)), dot(inverted,vec3(.426,1.43,-.856))), 0.0, 1.0);
        }
        float curve = sin(angle);
        // Diffuse light stays bright even on a steep turn. Most of the
        // depth comes from the cast shadow on the page underneath.
        vec3 light = vec3(1.0) - vec3(.085, .095, .11) * curve * curve;
        if (gl_FrontFacing) light *= 1.0 - occlusion;
        float highlight = .038 * pow(max(0.0, sin(angle * 2.0)), 6.0);
        float tooth = noiseAt(paper * .9);
        float fibre = noiseAt(vec2(.29 * paper.x + .1 * paper.y, .86 * paper.y - .3 * paper.x));
        float fleck = noiseAt(paper * .12);
        float textureLight = (.058 * tooth + .031 * fibre + .014 * fleck) * lift;
        color *= light + vec3(textureLight + highlight);
        // Only shade the bound edge. A raised corner crossing the spine
        // must obscure the shadow on the stationary spread beneath it.
        float edge = min(texCoord.x, 1.0 - texCoord.x);
        float bound = ${options.forward ? "texCoord.x" : "1.0 - texCoord.x"};
        color *= 1.0 - .36 * exp(-bound * 24.0);
        color *= 1.0 - .16 * lift * (1.0 - smoothstep(0.0,.004,edge));
        gl_FragColor = vec4(color, 1.0);
      }
    `);
    const program = gl.createProgram();
    if (!program) throw new Error("Unable to allocate page program");
    resources.push(() => gl.deleteProgram(program));
    gl.attachShader(program, vertex); gl.attachShader(program, fragment); gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error("Unable to link page shader");
    gl.useProgram(program);
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = shadow.width = Math.round(options.width * ratio);
    const surfaceHeight = options.height + options.foot;
    canvas.height = Math.round(surfaceHeight * ratio);
    shadow.height = Math.round(options.height * ratio);
    gl.viewport(0, 0, canvas.width, canvas.height);
    const texture = (source: HTMLCanvasElement, unit: number, name: string) => {
      const result = gl.createTexture();
      if (!result) throw new Error("Unable to allocate page texture");
      resources.push(() => gl.deleteTexture(result));
      gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, result);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.uniform1i(gl.getUniformLocation(program, name), unit);
    };
    texture(options.front, 0, "front"); texture(options.back, 1, "back");
    const tile = gl.createTexture();
    if (!tile) throw new Error("Unable to allocate grain texture");
    resources.push(() => gl.deleteTexture(tile));
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, tile);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, TILE, TILE, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, grainTile());
    // Filter out detail as the paper turns edge-on to avoid shimmering.
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.uniform1i(gl.getUniformLocation(program, "grain"), 2);
    gl.uniform2f(gl.getUniformLocation(program, "paperSize"), options.width / 2, options.height);
    gl.uniform1f(gl.getUniformLocation(program, "sheets"), options.sheets);
    gl.uniform1i(gl.getUniformLocation(program, "darkPaper"), options.darkPaper ? 1 : 0);
    const solid = options.sheets > 1;
    const edgeUniform = gl.getUniformLocation(program, "cutEdge");
    const liftUniform = gl.getUniformLocation(program, "lift");
    const vertices = new Float32Array(FACE_SIZE * STRIDE * (solid ? 2 : 1));
    const indices: number[] = [];
    for (let row = 0; row < ROWS; row++) for (let col = 0; col < COLUMNS; col++) {
      const a = row * (COLUMNS + 1) + col, b = a + COLUMNS + 1;
      indices.push(a, a + 1, b, a + 1, b + 1, b);
    }
    // Join the two printed faces only at the three exposed edges. There
    // are no intermediate leaves, seams or independently timed meshes.
    if (solid) indices.push(...indices.map(index => index + FACE_SIZE));
    const faceCount = indices.length;
    if (solid) {
      const join = (a: number, b: number) =>
        indices.push(a, b, a + FACE_SIZE, b, b + FACE_SIZE, a + FACE_SIZE);
      for (let col = 0; col < COLUMNS; col++) {
        join(col, col + 1);
        join(FACE_SIZE - col - 1, FACE_SIZE - col - 2);
      }
      for (let row = 0; row < ROWS; row++) {
        const a = row * (COLUMNS + 1) + COLUMNS;
        join(a, a + COLUMNS + 1);
      }
    }
    const vertexBuffer = gl.createBuffer(), indexBuffer = gl.createBuffer();
    resources.push(() => { gl.deleteBuffer(vertexBuffer); gl.deleteBuffer(indexBuffer); });
    gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, vertices.byteLength, gl.DYNAMIC_DRAW);
    for (const [name, size, offset] of [["position", 3, 0], ["uv", 2, 3], ["bend", 1, 5], ["shade", 1, 6], ["depth", 1, 7]] as const) {
      const location = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(location); gl.vertexAttribPointer(location, size, gl.FLOAT, false, STRIDE * 4, offset * 4);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
    gl.frontFace(options.forward ? gl.CW : gl.CCW);
    const sign = options.forward ? 1 : -1;
    const pageWidth = options.width / 2;
    const aspect = options.height / pageWidth;
    // Follow the resting page profile near the spine. The gutter stays at
    // the board even when the outer edge rests on a deep stack of paper.
    const bend = Math.min(74, pageWidth * .16);
    const riseWeight = Float32Array.from({ length: COLUMNS + 1 }, (_, col) => {
      const t = Math.min(1, col * pageWidth / (COLUMNS * bend));
      return t * t * (3 - 2 * t);
    });
    const minX = new Float32Array(ROWS + 1), maxX = new Float32Array(ROWS + 1);
    const shadowContext = shadow.getContext("2d");
    return {
      draw(progress: number, rise: number) {
        const lift = Math.sin(Math.PI * progress);
        minX.fill(0); maxX.fill(0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.uniform1f(liftUniform, lift);
        const thickness = bundleThickness(options.sheets, pageWidth, progress) / pageWidth;
        for (let row = 0; row <= ROWS; row++) {
          const v = row / ROWS;
          const profile = curlProfile(v, progress, aspect, options.bottom, options.sheets);
          const tip = profile(1);
          for (let col = 0; col <= COLUMNS; col++) {
            const u = col / COLUMNS;
            const point = profile(u);
            const projected = sign * (point.x * pageWidth + point.z * 19);
            minX[row] = Math.min(minX[row], projected);
            maxX[row] = Math.max(maxX[row], projected);
            const base = (row * (COLUMNS + 1) + col) * STRIDE;
            vertices[base] = sign * point.x;
            const y = point.y * pageWidth + options.foot - riseWeight[col] * rise;
            vertices[base+1] = 1 - y * 2 / surfaceHeight;
            vertices[base+2] = -point.z * .85;
            vertices[base+3] = options.forward ? u : 1 - u;
            vertices[base+4] = v;
            vertices[base+5] = point.angle;
            // The lifted free edge casts a short shadow onto the still-flat
            // part of a single sheet, distinguishing two white surfaces.
            vertices[base+6] = tip.z > point.z && tip.angle > Math.PI / 2
              ? .18 * lift * Math.exp(-Math.abs(point.x - tip.x) * 21) : 0;
            if (solid) {
              const reverse = base + FACE_SIZE * STRIDE;
              vertices.copyWithin(reverse, base, base + STRIDE);
              vertices[reverse+7] = 1;
              // Offset along the normal of the shared arc, tapering at the spine.
              const depth = thickness * Math.min(1, u * 12);
              vertices[reverse] += sign * depth * Math.sin(point.angle);
              vertices[reverse+1] -= depth * .32 * Math.cos(point.angle);
              vertices[reverse+2] += depth * .85 * Math.cos(point.angle);
            }
          }
        }
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, vertices);
        gl.uniform1i(edgeUniform, 0);
        gl.drawElements(gl.TRIANGLES, faceCount, gl.UNSIGNED_SHORT, 0);
        if (solid) {
          gl.uniform1i(edgeUniform, 1);
          gl.drawElements(gl.TRIANGLES, indices.length - faceCount, gl.UNSIGNED_SHORT, faceCount * Uint16Array.BYTES_PER_ELEMENT);
        }
        if (shadowContext) {
          const ctx = shadowContext;
          ctx.clearRect(0, 0, shadow.width, shadow.height);
          ctx.save(); ctx.scale(ratio, ratio);
          // Trace the projected silhouette, including the fold where it
          // extends past the free edge of the sheet.
          // Paint the silhouette off-canvas so only its soft shadow is
          // projected onto the book. Filling it in place creates a second,
          // translucent page shape beyond the actual edge.
          ctx.translate(pageWidth - options.width * 2, 0);
          ctx.shadowOffsetX = options.width * 2 * ratio;
          ctx.shadowOffsetY = 4 * lift * ratio;
          ctx.shadowColor = `rgba(32,19,6,${.38 * lift})`;
          ctx.shadowBlur = (6 + (solid ? 33 : 19) * lift) * ratio;
          ctx.beginPath();
          for (let r = 0; r <= ROWS; r++) ctx.lineTo(maxX[r], r * options.height / ROWS);
          for (let r = ROWS; r >= 0; r--) ctx.lineTo(minX[r], r * options.height / ROWS);
          ctx.closePath(); ctx.fill(); ctx.restore();
        }
      },
      dispose() {
        resources.reverse().forEach((dispose) => dispose());
        // Strict Mode immediately reattaches the same canvas after effect cleanup.
        queueMicrotask(() => {
          if (!canvas.isConnected) gl.getExtension("WEBGL_lose_context")?.loseContext();
        });
      },
    };
  } catch {
    resources.reverse().forEach((dispose) => dispose());
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return null;
  }
}
