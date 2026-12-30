// WebGL2 の表示。元の絵に、LUT (仕上がり) と UE の値 (ホイールだけで作った絵) の 2 本を掛け比べる。
// 境目の左側・右側に出す物を選ぶ: 0 = 元、1 = LUT、2 = UE の値、3 = LUT と UE の差 (差の大きい所だけ色を付ける)
const VS = `#version 300 es
in vec2 p; out vec2 v; void main(){ v = vec2(p.x*.5+.5, .5-p.y*.5); gl_Position = vec4(p,0.,1.); }`, FS = `#version 300 es
precision highp float; precision highp sampler3D; in vec2 v; out vec4 o;
uniform sampler2D img; uniform sampler3D lut, ue; uniform float n, m, px, asp, split; uniform vec2 side; uniform vec4 cut; uniform vec2 mini;
vec3 lin(vec3 c){ return mix(c/12.92, pow((c+.055)/1.055, vec3(2.4)), step(.04045, c)); }
vec3 lab(vec3 c){ c = lin(c); vec3 k = pow(max(vec3(dot(c, vec3(.4122214708,.5363325363,.0514459929)), dot(c, vec3(.2119034982,.6806995451,.1073969566)), dot(c, vec3(.0883024619,.2817188376,.6299787005))), 1e-6), vec3(1./3.));
  return vec3(dot(k, vec3(.2104542553,.7936177850,-.0040720468)), dot(k, vec3(1.9779984951,-2.4285922050,.4505937099)), dot(k, vec3(.0259040371,.7827717662,-.8086757660))); }
vec3 L(vec3 c){ return texture(lut, c*(n-1.)/n + .5/n).rgb; }
vec3 U(vec3 c){ return texture(ue, c*(m-1.)/m + .5/m).rgb; }
vec3 pick(float s, vec3 c){
  if (s < .5) return c; if (s < 1.5) return L(c); if (s < 2.5) return U(c);
  vec3 a = L(c), b = U(c); float d = distance(lab(a), lab(b))*100., g = dot(a, vec3(.3,.6,.1))*.55 + .06;
  vec3 h = mix(vec3(.98,.80,.25), vec3(.95,.20,.12), smoothstep(5., 12., d)); return mix(vec3(g), h, smoothstep(2., 5., d)*.88); }
void main(){ if (mini.x > 0.) { vec3 s = vec3(0.); for (int i = 0; i < 36; i++) s += texture(img, vec2(v.x, 1. - v.y) + (vec2(float(i % 6), float(i / 6)) - 2.5) / 6. / mini).rgb; o = vec4(s / 36., 1.); return; }
  vec3 c = texture(img, v).rgb; float d = dot((v - cut.xy)*vec2(asp, 1.), cut.zw);
  o = vec4(pick(split > .5 && d < 0. ? side.x : side.y, c), 1.); if (split > .5 && abs(d) < px) o = vec4(1.); }`;
export class GLView {
  constructor(c) {
    this.c = c; const gl = this.gl = c.getContext('webgl2', { preserveDrawingBuffer: true, alpha: false });
    if (!gl) throw new Error('このブラウザでは WebGL2 が使えないため、表示できません');
    const P = gl.createProgram();
    for (const [t, s] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]]) { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); gl.attachShader(P, x); }
    gl.linkProgram(P); if (!gl.getProgramParameter(P, gl.LINK_STATUS)) throw new Error('表示の準備に失敗しました: ' + gl.getProgramInfoLog(P)); gl.useProgram(P);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const l = gl.getAttribLocation(P, 'p'); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 2, gl.FLOAT, false, 0, 0);
    this.u = Object.fromEntries(['n', 'm', 'px', 'asp', 'split', 'side', 'cut', 'img', 'lut', 'ue', 'mini'].map(k => [k, gl.getUniformLocation(P, k)]));
    gl.uniform1i(this.u.img, 0); gl.uniform1i(this.u.lut, 1); gl.uniform1i(this.u.ue, 2); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    for (const [i, d] of [[0, gl.TEXTURE_2D], [1, gl.TEXTURE_3D], [2, gl.TEXTURE_3D]]) {
      gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(d, gl.createTexture());
      for (const q of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(d, q, gl.LINEAR);
      for (const q of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(d, q, gl.CLAMP_TO_EDGE);
    }
    gl.getExtension('OES_texture_float_linear'); gl.getError();
    this.split = true; this.side = [0, 1]; this.cx = this.cy = .5; this.ang = 0; this.max = gl.getParameter(gl.MAX_TEXTURE_SIZE); this.ok = this.n = this.m = 0;
  }
  tex(i, L, n) { const gl = this.gl; gl.activeTexture(gl.TEXTURE0 + i); gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, n, n, n, 0, gl.RGB, gl.FLOAT, L); }
  setLut(L, n) { this.tex(1, L, n); this.n = n; if (!this.m) this.setUe(L, n); this.draw(); }
  setUe(L, n) { this.tex(2, L, n); this.m = n; this.draw(); }
  /** 今の元の絵を w×h に縮めた画素 (上の行から)。GPU の中で縮めるので、毎コマ呼んでも軽い */
  mini(w, h) {
    const gl = this.gl; if (!this.fb) { this.fb = gl.createFramebuffer(); const r = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, r); gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, w, h); gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, r); this.mp = new Uint8Array(w * h * 4); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb); gl.viewport(0, 0, w, h); gl.uniform2f(this.u.mini, w, h); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, this.mp); gl.uniform2f(this.u.mini, 0, 0); gl.bindFramebuffer(gl.FRAMEBUFFER, null); return this.mp;
  }
  /** seen: 絵を入れてから描くまでの間に呼ぶ (ここで LUT を替えると、新しい絵と同じコマで出る) */
  setSource(s, w, h, seen) {
    const gl = this.gl; if (this.c.width !== w || this.c.height !== h) Object.assign(this.c, { width: w, height: h });
    gl.activeTexture(gl.TEXTURE0); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, s); this.ok = 1; if (seen) { this.hold = true; try { seen(); } finally { this.hold = false; } } this.draw();
  }
  draw(side = this.side, split = this.split) {
    if (!this.ok || !this.n || this.hold) return; const gl = this.gl, { width: w, height: h } = this.c, u = this.u; gl.viewport(0, 0, w, h);
    gl.uniform1f(u.n, this.n); gl.uniform1f(u.m, this.m); gl.uniform1f(u.split, split ? 1 : 0); gl.uniform2f(u.side, ...side); gl.uniform1f(u.asp, w / h);
    gl.uniform4f(u.cut, this.cx, this.cy, Math.cos(this.ang), Math.sin(this.ang)); gl.uniform1f(u.px, .7 / Math.max(1, this.c.clientHeight || h)); gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  /** 仕上がり (which: 1 = LUT、2 = UE の値) だけを描いて canvas に写し、表示を戻す */
  shot(which = 1, W = this.c.width, H = this.c.height) {
    this.draw([which, which], false); const c = Object.assign(document.createElement('canvas'), { width: W, height: H }), k = Math.max(W / this.c.width, H / this.c.height), w = this.c.width * k, h = this.c.height * k;
    const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(this.c, (W - w) / 2, (H - h) / 2, w, h); this.draw(); return c;
  }
}
