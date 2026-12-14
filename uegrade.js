'use strict';
/* UE (5.x) の Post Process Color Grading を同じ式で計算する。
 * 出典: Engine/Shaders/Private/PostProcessCombineLUTs.usf (ColorCorrect / ColorCorrectAll / CombineLUTsCommon)、TonemapCommon.ush (FilmToneMap / WhiteBalance)。
 * 作業色空間は既定の sRGB 線形、Expand Gamut 1.0 を前提にする。トーンマッパーは 3 つの方式から選ぶ (setMethod。既定は Filmic):
 *   filmic = 既定の Filmic (Slope 0.88 / Toe 0.55 / Shoulder 0.26 / BlackClip 0 / WhiteClip 0.04、Blue Correction 0.6、Tone Curve Amount 1.0)。式で計算する
 *   aces2 / aces1 = Tonemapping Method: Standard ACES (r.HDR.Aces.Version 2 = ACES 2.0 / 1 = ACES 1.3)。式は写さず、UE 5.9 の実機で測った表
 *     (ホイールの後の AP1 の値 → 表示 sRGB。models/ue_tm_<方式>_fwd.u16) を三線形補間で引く。Film の 5 値・Tone Curve Amount・Blue Correction は ACES では効かない
 * ホイールまで (White Balance → AP1 → Expand Gamut → ホイール) はどの方式も同じ。違うのはホイールの後 (post) と、その逆変換の表だけ。
 *
 * このツールが扱うのは表示用に仕上がった sRGB の映像なので、次のように当てはめる:
 *   表示色 x → (トーンマッパーの逆) → シーン線形 s → ホイール → トーンマッパー → 表示色
 * 「UE が既定の設定で描いた絵 = 素の映像」とみなし、その上にホイールの値を足したときの変化を映像に掛ける。
 * トーンマッパーの逆は 65^3 の表 (models/ue_tm_inv65.u16) を補間して引き、順計算とのずれを 1 回詰める。補間の誤差を消すため、
 *   出力 = x + pipeline(s, ホイール) - pipeline(s, 何もしない)
 * で計算する (ホイールが既定値なら厳密に x のまま)。 */
(function () {
  const m3 = (A, B) => { const o = new Array(9); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j]; return o; };
  const AP0_2_XYZ = [0.9525523959, 0.0, 0.0000936786, 0.3439664498, 0.7281660966, -0.0721325464, 0.0, 0.0, 1.0088251844];
  const XYZ_2_AP0 = [1.0498110175, 0.0, -0.0000974845, -0.4959030231, 1.3733130458, 0.0982400361, 0.0, 0.0, 0.9912520182];
  const AP1_2_XYZ = [0.6624541811, 0.1340042065, 0.1561876870, 0.2722287168, 0.6740817658, 0.0536895174, -0.0055746495, 0.0040607335, 1.0103391003];
  const XYZ_2_AP1 = [1.6410233797, -0.3248032942, -0.2364246952, -0.6636628587, 1.6153315917, 0.0167563477, 0.0117218943, -0.0082844420, 0.9883948585];
  const AP0_2_AP1 = [1.4514393161, -0.2365107469, -0.2149285693, -0.0765537734, 1.1762296998, -0.0996759264, 0.0083161484, -0.0060324498, 0.9977163014];
  const Y = [0.2722287168, 0.6740817658, 0.0536895174]; // AP1 の輝度
  const XYZ_2_sRGB = [3.2409699419, -1.5373831776, -0.4986107603, -0.9692436363, 1.8759675015, 0.0415550574, 0.0556300797, -0.2039769589, 1.0569715142];
  const sRGB_2_XYZ = [0.4123907993, 0.3575843394, 0.1804807884, 0.2126390059, 0.7151686788, 0.0721923154, 0.0193308187, 0.1191947798, 0.9505321522];
  const D65_2_D60 = [1.0130349146, 0.0061052578, -0.0149709436, 0.0076982301, 0.9981633521, -0.0050320385, -0.0028413174, 0.0046851567, 0.9245061375];
  const D60_2_D65 = [0.9872240087, -0.0061132286, 0.0159532883, -0.0075983718, 1.0018614847, 0.0053300358, 0.0030725771, -0.0050959615, 1.0816806031];
  const sRGB_2_AP1 = m3(XYZ_2_AP1, m3(D65_2_D60, sRGB_2_XYZ)), AP1_2_sRGB = m3(XYZ_2_sRGB, m3(D60_2_D65, AP1_2_XYZ));
  const AP1_2_AP0 = m3(XYZ_2_AP0, AP1_2_XYZ), AP0_2_AP1x = m3(XYZ_2_AP1, AP0_2_XYZ);
  const BlueCorrect = [0.9404372683, -0.0183068787, 0.0778696104, 0.0083786969, 0.8286599939, 0.1629613092, 0.0005471261, -0.0008833746, 1.0003362486];
  const BlueCorrectInv = [1.06318, 0.0233956, -0.0865726, -0.0106337, 1.20632, -0.19569, -0.000590887, 0.00105248, 0.999538];
  const BlueAP1 = m3(AP0_2_AP1x, m3(BlueCorrect, AP1_2_AP0)), BlueInvAP1 = m3(AP0_2_AP1x, m3(BlueCorrectInv, AP1_2_AP0));
  const Wide_2_XYZ = [0.5441691, 0.2395926, 0.1666943, 0.2394656, 0.7021530, 0.0583814, -0.0023439, 0.0361834, 1.0552183];
  const ExpandMat = m3(m3(XYZ_2_AP1, Wide_2_XYZ), AP1_2_sRGB);
  const Bradford = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296];
  const BradfordInv = [0.9869929, -0.1470543, 0.1599627, 0.4323053, 0.5183603, 0.0492912, -0.0085287, 0.0400428, 0.9684867];
  const BLUE = 0.6, EXPAND = 1.0;
  const s2l = c => c > 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92;
  const l2s = c => c > 0.0031308 ? 1.055 * c ** (1 / 2.4) - 0.055 : c * 12.92;
  const sstep = (a, b, x) => { let t = (x - a) / (b - a); t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); };

  /* ---------- White balance ---------- */
  function planckUV(T) {
    return [(0.860117757 + 1.54118254e-4 * T + 1.28641212e-7 * T * T) / (1.0 + 8.42420235e-4 * T + 7.08145163e-7 * T * T),
      (0.317398726 + 4.22806245e-5 * T + 4.20481691e-8 * T * T) / (1.0 - 2.89741816e-5 * T + 1.61456053e-7 * T * T)];
  }
  const uv2xy = (u, v) => [3 * u / (2 * u - 8 * v + 4), 2 * v / (2 * u - 8 * v + 4)];
  function wbMatrix(temp, tint) { // 作業色空間 (sRGB 線形) での 3x3。6500 / 0 でほぼ恒等
    let src;
    if (temp < 4000) src = uv2xy(...planckUV(temp));
    else { const T = temp * (1.4388 / 1.438), o = 1 / T, x = T <= 7000 ? 0.244063 + (0.09911e3 + (2.9678e6 - 4.6070e9 * o) * o) * o : 0.237040 + (0.24748e3 + (1.9018e6 - 2.0064e9 * o) * o) * o; src = [x, -3 * x * x + 2.87 * x - 0.275]; }
    const [u, v] = planckUV(temp), T = temp;
    let ud = (-1.13758118e9 - 1.91615621e6 * T - 1.53177 * T * T) / (1.41213984e6 + 1189.62 * T + T * T) ** 2;
    let vd = (1.97471536e9 - 705674.0 * T - 308.607 * T * T) / (6.19363586e6 - 179.456 * T + T * T) ** 2;
    const n = Math.hypot(ud, vd); ud /= n; vd /= n;
    const iso = uv2xy(u + vd * tint * 0.05, v - ud * tint * 0.05), pl = uv2xy(u, v);
    src = [src[0] + iso[0] - pl[0], src[1] + iso[1] - pl[1]];
    const XYZ = xy => [xy[0] / xy[1], 1, (1 - xy[0] - xy[1]) / xy[1]], mv = (M, a) => [0, 1, 2].map(i => M[i * 3] * a[0] + M[i * 3 + 1] * a[1] + M[i * 3 + 2] * a[2]);
    const s = mv(Bradford, XYZ(src)), d = mv(Bradford, XYZ([0.31270, 0.32900]));
    const vk = [d[0] / s[0], 0, 0, 0, d[1] / s[1], 0, 0, 0, d[2] / s[2]];
    return m3(XYZ_2_sRGB, m3(m3(BradfordInv, m3(vk, Bradford)), sRGB_2_XYZ));
  }

  /* ---------- パラメータ ---------- */
  const ROWS = ['sat', 'con', 'gam', 'gain', 'off'], RANGES = ['g', 's', 'm', 'h'];
  const UNAME = { sat: 'Saturation', con: 'Contrast', gam: 'Gamma', gain: 'Gain', off: 'Offset' }, RNAME = { g: '', s: 'Shadows', m: 'Midtones', h: 'Highlights' };
  const LO = { sat: 0, con: 0.1, gam: 0.2, gain: 0, off: -1 }, HI = { sat: 2, con: 2, gam: 2, gain: 2, off: 1 };
  const reg0 = () => ({ sat: [1, 1, 1, 1], con: [1, 1, 1, 1], gam: [1, 1, 1, 1], gain: [1, 1, 1, 1], off: [0, 0, 0, 0] });
  const DEF = () => ({ g: reg0(), s: reg0(), m: reg0(), h: reg0(), shMax: 0.09, hiMin: 0.5, hiMax: 1.0, temp: 6500, tint: 0 });
  const eff = (r, k) => k === 'off' ? [r.off[0] + r.off[3], r.off[1] + r.off[3], r.off[2] + r.off[3]] : [r[k][0] * r[k][3], r[k][1] * r[k][3], r[k][2] * r[k][3]]; // 効く値: XYZ*W (Offset は XYZ+W)
  const regIdentity = r => ROWS.every(k => eff(r, k).every(v => Math.abs(v - (k === 'off' ? 0 : 1)) < 1e-9));
  const isIdentity = P => RANGES.every(k => regIdentity(P[k])) && Math.abs(P.temp - 6500) < 0.5 && Math.abs(P.tint) < 1e-9;
  function validate(o) {
    const d = DEF(), num = v => typeof v === 'number' && Number.isFinite(v);
    if (!o || typeof o !== 'object') return d;
    for (const r of RANGES) for (const k of ROWS) { const a = o[r] && o[r][k]; if (Array.isArray(a) && a.length === 4 && a.every(num)) d[r][k] = a.map(v => Math.min(8, Math.max(-8, v))); }
    if (num(o.shMax)) d.shMax = Math.min(1, Math.max(0.001, o.shMax));
    if (num(o.hiMin)) d.hiMin = Math.min(1, Math.max(0, o.hiMin));
    if (num(o.hiMax)) d.hiMax = Math.min(10, Math.max(d.hiMin + 0.001, o.hiMax));
    if (num(o.temp)) d.temp = Math.min(15000, Math.max(1500, o.temp));
    if (num(o.tint)) d.tint = Math.min(1, Math.max(-1, o.tint));
    return d;
  }

  /* ---------- 式 ---------- */
  // 1 つの範囲: 彩度 → コントラスト (0.18 を軸にしたべき乗) → ガンマ → ゲイン → オフセット。e = [sat3, con3, 1/gam3, gain3, off3]
  function cc(c, e, o) {
    const l = c[0] * Y[0] + c[1] * Y[1] + c[2] * Y[2];
    for (let i = 0; i < 3; i++) {
      let v = l + (c[i] - l) * e[i]; if (v < 0) v = 0;
      v = Math.pow(Math.max(v / 0.18, 1e-12), e[3 + i]) * 0.18;
      v = Math.pow(Math.max(v, 1e-12), e[6 + i]);
      o[i] = v * e[9 + i] + e[12 + i];
    }
  }
  function compileCC(P) { // 範囲ごとの効く値をまとめる (Global は各範囲の値に掛け算、Offset は足し算)
    const G = ROWS.map(k => eff(P.g, k)), smh = !['s', 'm', 'h'].every(k => regIdentity(P[k]));
    const mk = r => { const e = new Float64Array(15); ROWS.forEach((k, j) => { const a = r ? eff(r, k) : null; for (let i = 0; i < 3; i++) { const v = k === 'off' ? G[j][i] + (a ? a[i] : 0) : G[j][i] * (a ? a[i] : 1); e[j * 3 + i] = k === 'gam' ? 1 / Math.max(v, 1e-6) : v; } }); return e; };
    return smh ? { smh, s: mk(P.s), m: mk(P.m), h: mk(P.h), shMax: P.shMax, hiMin: P.hiMin, hiMax: P.hiMax } : { smh, g: mk(null) };
  }
  const tA = [0, 0, 0], tB = [0, 0, 0], tC = [0, 0, 0];
  function ccAll(c, C, o) {
    if (!C.smh) return cc(c, C.g, o);
    const l = c[0] * Y[0] + c[1] * Y[1] + c[2] * Y[2], ws = 1 - sstep(0, C.shMax, l), wh = sstep(C.hiMin, C.hiMax, l), wm = 1 - ws - wh;
    cc(c, C.s, tA); cc(c, C.m, tB); cc(c, C.h, tC);
    for (let i = 0; i < 3; i++) o[i] = tA[i] * ws + tB[i] * wm + tC[i] * wh;
  }
  // Filmic トーンカーブの定数 (既定値)
  const F = { slope: 0.88, toe: 0.55, shoulder: 0.26, black: 0, white: 0.04 };
  const ToeScale = 1 + F.black - F.toe, ShScale = 1 + F.white - F.shoulder;
  const ToeMatch = (() => { const bt = (0.18 + F.black) / ToeScale - 1; return Math.log10(0.18) - 0.5 * Math.log((1 + bt) / (1 - bt)) * (ToeScale / F.slope); })();
  const StraightMatch = (1 - F.toe) / F.slope - ToeMatch, ShMatch = F.shoulder / F.slope - StraightMatch;
  const mulv = (M, a, o) => { const x = a[0], y = a[1], z = a[2]; o[0] = M[0] * x + M[1] * y + M[2] * z; o[1] = M[3] * x + M[4] * y + M[5] * z; o[2] = M[6] * x + M[7] * y + M[8] * z; };
  const f0 = [0, 0, 0], f1 = [0, 0, 0];
  function film(c, o) { // AP1 → AP1 (FilmToneMap)
    mulv(AP1_2_AP0, c, f0);
    let r = f0[0], g = f0[1], b = f0[2];
    const mn = Math.min(r, g, b), mx = Math.max(r, g, b), sat = (Math.max(mx, 1e-10) - Math.max(mn, 1e-10)) / Math.max(mx, 1e-2);
    const yc = (b + g + r + 1.75 * Math.sqrt(Math.max(b * (b - g) + g * (g - r) + r * (r - b), 1e-20))) / 3;
    const x = (sat - 0.4) / 0.2, t0 = Math.max(1 - Math.abs(0.5 * x), 0), s = 0.5 * (1 + Math.sign(x) * (1 - t0 * t0));
    const gin = 0.05 * s, gmid = 0.08, glow = yc <= 2 / 3 * gmid ? gin : yc >= 2 * gmid ? 0 : gin * (gmid / Math.max(yc, 1e-10) - 0.5);
    r *= 1 + glow; g *= 1 + glow; b *= 1 + glow;
    let hue = Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b + 1e-30) * 180 / Math.PI; if (hue < 0) hue += 360;
    const ch = hue > 180 ? hue - 360 : hue, hw = sstep(0, 1, 1 - Math.abs(2 * ch / 135)) ** 2;
    r += hw * sat * (0.03 - r) * (1 - 0.82);
    f0[0] = r; f0[1] = g; f0[2] = b; mulv(AP0_2_AP1, f0, f1);
    for (let i = 0; i < 3; i++) if (f1[i] < 0) f1[i] = 0;
    let l = f1[0] * Y[0] + f1[1] * Y[1] + f1[2] * Y[2];
    for (let i = 0; i < 3; i++) {
      const w = l + (f1[i] - l) * 0.96, lc = Math.log10(Math.max(w, 1e-10)), st = F.slope * (lc + StraightMatch);
      const toe = lc < ToeMatch ? -F.black + (2 * ToeScale) / (1 + Math.exp((-2 * F.slope / ToeScale) * (lc - ToeMatch))) : st;
      const sh = lc > ShMatch ? (1 + F.white) - (2 * ShScale) / (1 + Math.exp((2 * F.slope / ShScale) * (lc - ShMatch))) : st;
      let t = (lc - ToeMatch) / (ShMatch - ToeMatch); t = t < 0 ? 0 : t > 1 ? 1 : t; if (ShMatch < ToeMatch) t = 1 - t; t = (3 - 2 * t) * t * t;
      f0[i] = toe + (sh - toe) * t;
    }
    l = f0[0] * Y[0] + f0[1] * Y[1] + f0[2] * Y[2];
    for (let i = 0; i < 3; i++) o[i] = Math.max(l + (f0[i] - l) * 0.93, 0);
  }
  const p0 = [0, 0, 0], p1 = [0, 0, 0];
  function pre(lin, M, o) { // シーン線形 (sRGB) → AP1、Expand Gamut。M = sRGB_2_AP1 (× White Balance)
    mulv(M, lin, o);
    const l = o[0] * Y[0] + o[1] * Y[1] + o[2] * Y[2], d = Math.max(l, 1e-10), a = o[0] / d - 1, b = o[1] / d - 1, c = o[2] / d - 1;
    const amt = (1 - Math.pow(2, -4 * (a * a + b * b + c * c))) * (1 - Math.pow(2, -4 * EXPAND * l * l));
    mulv(ExpandMat, o, p0); for (let i = 0; i < 3; i++) o[i] += (p0[i] - o[i]) * amt;
  }
  /* ACES の表: 軸ごとに FM 点。添字 0 = 値 0、添字 1.. = log2 で FLO..FHI を等間隔 (0 と 2^FLO の間は線形)。値は表示 sRGB (0..1)。添字 ((b*FM+g)*FM+r)*3。
   * 作り方は README の「UE のトーンマップの方式」。範囲の外 (2^FHI より上) は端の値 */
  let FWD = null, FM = 0, FQ = 0; const FLO = -11, FHI = 5, FZ = 2 ** FLO;
  const fpos = v => v <= 0 ? 0 : v < FZ ? v / FZ : Math.min(1 + (Math.log2(v) - FLO) * FQ, FM - 1);
  function postT(c, o) {
    const n = FM - 1, fr = fpos(c[0]), fg = fpos(c[1]), fb = fpos(c[2]);
    const r0 = Math.min(fr | 0, n - 1), g0 = Math.min(fg | 0, n - 1), b0 = Math.min(fb | 0, n - 1), tr = fr - r0, tg = fg - g0, tb = fb - b0;
    const i0 = ((b0 * FM + g0) * FM + r0) * 3, dg = FM * 3, db = FM * FM * 3;
    const w000 = (1 - tr) * (1 - tg) * (1 - tb), w100 = tr * (1 - tg) * (1 - tb), w010 = (1 - tr) * tg * (1 - tb), w110 = tr * tg * (1 - tb), w001 = (1 - tr) * (1 - tg) * tb, w101 = tr * (1 - tg) * tb, w011 = (1 - tr) * tg * tb, w111 = tr * tg * tb;
    for (let k = 0; k < 3; k++) { const i = i0 + k; o[k] = w000 * FWD[i] + w100 * FWD[i + 3] + w010 * FWD[i + dg] + w110 * FWD[i + dg + 3] + w001 * FWD[i + db] + w101 * FWD[i + db + 3] + w011 * FWD[i + db + dg] + w111 * FWD[i + db + dg + 3]; }
  }
  function post(c, o) { // ホイールの後: (ACES = 表) / (Filmic = Blue Correction → トーンカーブ → 逆 → sRGB)
    if (FWD) return postT(c, o);
    mulv(BlueAP1, c, p0); for (let i = 0; i < 3; i++) p0[i] = c[i] + (p0[i] - c[i]) * BLUE;
    film(p0, p1);
    mulv(BlueInvAP1, p1, p0); for (let i = 0; i < 3; i++) p0[i] = p1[i] + (p0[i] - p1[i]) * BLUE;
    mulv(AP1_2_sRGB, p0, p1);
    for (let i = 0; i < 3; i++) { const v = l2s(Math.max(p1[i], 0)); o[i] = v > 1 ? 1 : v; }
  }
  const q0 = [0, 0, 0], q1 = [0, 0, 0];
  // シーン線形色 → 表示 sRGB (UE の描画そのもの)。検算と LUT 用
  function scene(lin, P, o) { pre(lin, P ? m3(sRGB_2_AP1, wbMatrix(P.temp, P.tint)) : sRGB_2_AP1, q0); if (P) { ccAll(q0, compileCC(P), q1); post(q1, o); } else post(q0, o); return o; }

  /* ---------- トーンマッパーの逆 (表) ---------- */
  // 表は 65^3。各節点は、順計算 (pre → post) に対してレーベンバーグ・マーカート法で解いたシーン値 s の log2(s + INV_EPS)
  // (+INV_EPS は 0 付近の補間をなめらかにするため)。Uint16 (リトルエンディアン) で INV_LO..INV_HI を 65535 等分して持つ
  // (log2 の誤差 2e-4 以下)。添字 ((b*N+g)*N+r)*3。色域の外の表示色 (どのシーン値でも出ない色) の節点は、表示の差の二乗和が最小のシーン値。
  // 作り方は README の「逆変換の表」
  let INV = null; const NI = 65, INV_LO = -12, INV_HI = 4.66, INV_EPS = 2 ** -12;
  /* 方式ごとの表。inv = 逆変換 (全方式)、fwd = ACES の順方向。使う方式の表だけを読む (読んだものは覚えておく)。
   * setMethod(id) は読み終わってから切り替える (それまでは前の方式で計算が続く)。UEG.ready = いちばん新しい setMethod の約束 (まだ無ければ Filmic を読む) */
  const TM = {
    filmic: { label: 'Filmic', inv: 'models/ue_tm_inv65.u16' },
    aces2: { label: 'ACES 2.0', inv: 'models/ue_tm_aces2_inv65.u16', fwd: 'models/ue_tm_aces2_fwd.u16' },
    aces1: { label: 'ACES 1.3', inv: 'models/ue_tm_aces1_inv65.u16', fwd: 'models/ue_tm_aces1_fwd.u16' },
  };
  const VQ = (document.currentScript && new URL(document.currentScript.src).search) || '', tabs = {};
  const getU16 = u => fetch(u + VQ).then(r => { if (!r.ok) throw new Error(u + ' ' + r.status); return r.arrayBuffer(); }).then(b => new Uint16Array(b));
  function loadTM(id) {
    if (tabs[id]) return tabs[id];
    const m = TM[id], p = Promise.all([getU16(m.inv), m.fwd ? getU16(m.fwd) : null]).then(([q, f]) => {
      if (q.length !== NI * NI * NI * 3) throw new Error(m.inv + ' size');
      const inv = new Float32Array(q.length); for (let i = 0; i < q.length; i++) inv[i] = INV_LO + q[i] * ((INV_HI - INV_LO) / 65535);
      let fwd = null, fm = 0;
      if (f) { fm = Math.round(Math.cbrt(f.length / 3)); if (fm < 3 || fm * fm * fm * 3 !== f.length) throw new Error(m.fwd + ' size'); fwd = new Float32Array(f.length); for (let i = 0; i < f.length; i++) fwd[i] = f[i] / 65535; }
      return { inv, fwd, fm };
    });
    tabs[id] = p; p.catch(() => { if (tabs[id] === p) delete tabs[id]; }); // 失敗したら次の setMethod で読み直す
    return p;
  }
  let METHOD = 'filmic', pending = null;
  function setMethod(id) {
    if (!TM[id]) id = 'filmic';
    const p = loadTM(id).then(t => { if (pending === p) { INV = t.inv; FWD = t.fwd; FM = t.fm; FQ = t.fwd ? (t.fm - 2) / (FHI - FLO) : 0; METHOD = id; } });
    pending = p; return p;
  }
  const getReady = () => pending || setMethod('filmic');
  function invTM(x, o) { // 表示 sRGB → シーン線形 (sRGB)。添字 ((b*N+g)*N+r)
    const n = NI - 1, fr = Math.min(Math.max(x[0], 0), 1) * n, fg = Math.min(Math.max(x[1], 0), 1) * n, fb = Math.min(Math.max(x[2], 0), 1) * n;
    const r0 = Math.min(fr | 0, n - 1), g0 = Math.min(fg | 0, n - 1), b0 = Math.min(fb | 0, n - 1), tr = fr - r0, tg = fg - g0, tb = fb - b0;
    for (let c = 0; c < 3; c++) {
      let v = 0;
      for (let k = 0; k < 8; k++) { const dr = k & 1, dg = k >> 1 & 1, db = k >> 2; v += (dr ? tr : 1 - tr) * (dg ? tg : 1 - tg) * (db ? tb : 1 - tb) * INV[(((b0 + db) * NI + g0 + dg) * NI + r0 + dr) * 3 + c]; }
      o[c] = Math.max(Math.pow(2, v) - INV_EPS, 0);
    }
  }
  // 表示色 → シーン線形。白に近い色は逆変換が発散する (表示 1.0 はシーンで 25 以上) ので、最大成分を 0.9 付近でなだらかに頭打ちにしてから引く。
  // 飛んだハイライトには「少し手前の明るさの色に掛かる変化」がそのまま掛かる (UE のシーンには無い、表示済みの映像を扱うための近似)
  // 表の補間で引いた値 s を順計算すると、目標 t から e だけずれる。e が REFINE_TOL..REFINE_OFF のときは、ずれた分だけ引く場所をずらして
  // もう一度表を引き (s1 = invTM(t + (t − F(s))))、重み w で s に混ぜる。w は e について連続 (TOL→2·TOL で 0→1、FULL→OFF で 1→0) なので、
  // 入力を少し動かしても出力が跳ばない。e が大きい色 (色域の外: どのシーン値でも t は出ない) は表の値 (二乗和最小) をそのまま使う
  const KNEE = 0.8, TOP = 0.92, xk = [0, 0, 0], REFINE_TOL = 0.2 / 255, REFINE_FULL = 2 / 255, REFINE_OFF = 4 / 255;
  const rt = [0, 0, 0], rs = [0, 0, 0], ra = [0, 0, 0], rb = [0, 0, 0];
  const fwd = (s, o) => { pre(s, sRGB_2_AP1, ra); post(ra, o); };
  const dev = (f, t) => Math.max(Math.abs(f[0] - t[0]), Math.abs(f[1] - t[1]), Math.abs(f[2] - t[2]));
  // o: シーン線形。base を渡すと、o を順計算した表示色 (≒ 頭打ち後の目標) も入れて返す
  function toScene(x, o, base = rb) {
    const m = Math.max(x[0], x[1], x[2]); let t = x;
    if (m > KNEE) { const k = (KNEE + (TOP - KNEE) * (1 - Math.exp(-(m - KNEE) / (TOP - KNEE)))) / m; xk[0] = x[0] * k; xk[1] = x[1] * k; xk[2] = x[2] * k; t = xk; }
    invTM(t, o); fwd(o, base); const e = dev(base, t);
    if (e > REFINE_TOL && e < REFINE_OFF) {
      for (let c = 0; c < 3; c++) { const v = t[c] + (t[c] - base[c]); rt[c] = v < 0 ? 0 : v > 1 ? 1 : v; }
      invTM(rt, rs);
      const w = Math.min((e - REFINE_TOL) / REFINE_TOL, 1, (REFINE_OFF - e) / (REFINE_OFF - REFINE_FULL));
      for (let c = 0; c < 3; c++) o[c] += w * (rs[c] - o[c]);
      fwd(o, base);
    }
    return o;
  }
  /* 表示 sRGB の映像に掛ける変換を作る: fn(rgb, out)。ホイールが既定値なら恒等 */
  function compile(P) {
    if (!INV) throw new Error('UE tone map table is not loaded yet');
    if (isIdentity(P)) return (x, o) => { o[0] = x[0]; o[1] = x[1]; o[2] = x[2]; return o; };
    const C = compileCC(P), Mw = m3(sRGB_2_AP1, wbMatrix(P.temp, P.tint)), s = [0, 0, 0], a = [0, 0, 0], b = [0, 0, 0], g = [0, 0, 0], base = [0, 0, 0];
    return (x, o) => {
      toScene(x, s, base); // base = s を順計算した表示色 (変化だけを足すための基準)
      pre(s, Mw, a); ccAll(a, C, b); post(b, g);
      for (let i = 0; i < 3; i++) { const v = x[i] + g[i] - base[i]; o[i] = v < 0 ? 0 : v > 1 ? 1 : v; }
      return o;
    };
  }

  /* ---------- 当てはめ: 目標の変換 (表示 sRGB → 表示 sRGB) に近いホイールの値を探す ----------
   * Levenberg–Marquardt (数値微分)。まず Global の RGB 別 15 値、次に Shadows / Midtones / Highlights の 45 値を足す。
   * 人が触りやすい値にするため、既定値からの離れに小さな罰を付け (S/M/H は強め)、スライダーの範囲に収める。
   * xs: 素の色 [[r,g,b],…]、ys: 目標の色。opt.w: 色ごとの重み (省くと 1)。返り値 { P, mae (0-255), mae0 (何もしないとき) } */
  async function fit(xs, ys, opt = {}) {
    await getReady();
    const N = xs.length, A = new Float64Array(N * 3), B0 = new Float64Array(N * 3), T = new Float64Array(N * 3), s = [0, 0, 0], a = [0, 0, 0], o = [0, 0, 0];
    const P0v = opt.P0 ? validate(opt.P0) : null, Mw0 = P0v ? m3(sRGB_2_AP1, wbMatrix(P0v.temp, P0v.tint)) : sRGB_2_AP1; // White Balance は始めの値のまま (当てはめない)
    for (let i = 0; i < N; i++) { toScene(xs[i], s); pre(s, Mw0, a); fwd(s, o); for (let c = 0; c < 3; c++) { A[i * 3 + c] = a[c]; B0[i * 3 + c] = o[c]; T[i * 3 + c] = ys[i][c] - xs[i][c]; } } // 目標は「変化量」で合わせる
    const keys = [], lo = [], hi = [], id = [], lam = [];
    const levels = opt.smh === false ? [['g']] : [['g'], ['g', 's', 'm', 'h']];
    const build = rs => { keys.length = lo.length = hi.length = id.length = lam.length = 0; for (const r of rs) for (const k of ROWS) for (let c = 0; c < 3; c++) { keys.push([r, k, c]); lo.push(LO[k]); hi.push(HI[k]); id.push(k === 'off' ? 0 : 1); lam.push(r === 'g' ? 2e-6 : 3e-5); } };
    const P = opt.P0 ? validate(JSON.parse(JSON.stringify(opt.P0))) : DEF(), get = () => keys.map(([r, k, c]) => P[r][k][c]), set = v => keys.forEach(([r, k, c], j) => { P[r][k][c] = v[j]; }); // opt.P0: 始めの値 (省くと既定)
    const res = new Float64Array(N * 3), c3 = [0, 0, 0], g3 = [0, 0, 0];
    const W = new Float64Array(N).fill(1); if (opt.w) { let m = 0; for (let i = 0; i < N; i++) m += opt.w[i]; for (let i = 0; i < N; i++) W[i] = Math.sqrt(opt.w[i] * N / m); } // 二乗の重み (平均 1)
    const forward = out => { const C = compileCC(P); let e = 0; for (let i = 0; i < N; i++) { c3[0] = A[i * 3]; c3[1] = A[i * 3 + 1]; c3[2] = A[i * 3 + 2]; ccAll(c3, C, a); post(a, g3); for (let c = 0; c < 3; c++) { const r = (g3[c] - B0[i * 3 + c] - T[i * 3 + c]) * W[i]; out[i * 3 + c] = r; e += r * r; } } return e / (N * 3); };
    const pen = v => v.reduce((q, x, j) => q + lam[j] * (x - id[j]) ** 2, 0);
    const mae = () => { W.fill(1); forward(res); let q = 0; for (let i = 0; i < res.length; i++) q += Math.abs(res[i]); return q / res.length * 255; };
    let mae0 = 0; for (let i = 0; i < T.length; i++) mae0 += Math.abs(T[i]); mae0 = mae0 / T.length * 255;
    for (const rs of levels) {
      build(rs); const n = keys.length, J = new Float64Array(N * 3 * n), r1 = new Float64Array(N * 3);
      let v = get(), mu = 1e-3, cost = forward(res) + pen(v);
      for (let it = 0; it < (opt.iters || 14); it++) {
        for (let j = 0; j < n; j++) { const h = 1e-4, w = v.slice(); w[j] += h; set(w); forward(r1); for (let i = 0; i < r1.length; i++) J[i * n + j] = (r1[i] - res[i]) / h; }
        const H = new Float64Array(n * n), gvec = new Float64Array(n), M = N * 3;
        for (let i = 0; i < M; i++) { const ri = res[i], row = i * n; for (let p = 0; p < n; p++) { const jp = J[row + p]; if (jp === 0) continue; gvec[p] += jp * ri; for (let q = p; q < n; q++) H[p * n + q] += jp * J[row + q]; } }
        for (let p = 0; p < n; p++) { gvec[p] = gvec[p] / M + lam[p] * (v[p] - id[p]); for (let q = p; q < n; q++) { H[p * n + q] /= M; H[q * n + p] = H[p * n + q]; } H[p * n + p] += lam[p]; }
        let ok = false;
        for (let tries = 0; tries < 6 && !ok; tries++) {
          const d = solve(H, gvec, n, mu), w = v.map((x, j) => Math.min(hi[j], Math.max(lo[j], x - d[j])));
          set(w); const c1 = forward(r1) + pen(w);
          if (c1 < cost) { v = w; cost = c1; res.set(r1); mu = Math.max(mu / 3, 1e-7); ok = true; } else mu *= 5;
        }
        set(v); if (!ok) break;
        if (opt.onProgress) opt.onProgress(rs.length > 1 ? 'S/M/H' : 'Global', it); await new Promise(r => setTimeout(r));
      }
      set(v);
    }
    for (const r of RANGES) for (const k of ROWS) P[r][k] = normalize(k, P[r][k]);
    return { P, mae: mae(), mae0 };
  }
  function solve(H, g, n, mu) { // (H + mu*diag(H)) d = g をガウスの消去法で解く
    const A = new Float64Array(n * (n + 1));
    for (let i = 0; i < n; i++) { for (let j = 0; j < n; j++) A[i * (n + 1) + j] = H[i * n + j] + (i === j ? mu * (H[i * n + i] + 1e-9) : 0); A[i * (n + 1) + n] = g[i]; }
    for (let c = 0; c < n; c++) {
      let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r * (n + 1) + c]) > Math.abs(A[p * (n + 1) + c])) p = r;
      if (p !== c) for (let j = c; j <= n; j++) { const t = A[c * (n + 1) + j]; A[c * (n + 1) + j] = A[p * (n + 1) + j]; A[p * (n + 1) + j] = t; }
      const d = A[c * (n + 1) + c] || 1e-12;
      for (let r = c + 1; r < n; r++) { const f = A[r * (n + 1) + c] / d; if (f) for (let j = c; j <= n; j++) A[r * (n + 1) + j] -= f * A[c * (n + 1) + j]; }
    }
    const x = new Array(n);
    for (let i = n - 1; i >= 0; i--) { let s = A[i * (n + 1) + n]; for (let j = i + 1; j < n; j++) s -= A[i * (n + 1) + j] * x[j]; x[i] = s / (A[i * (n + 1) + i] || 1e-12); }
    return x;
  }
  /* ---------- 当てはめ (段階式): 値を選んで当てはめる ----------
   * keys: 動かす値の名前。'temp' 'tint' 'shMax' 'hiMin' 'hiMax'、ホイールは '範囲.行.成分' (例 'g.sat.3' = Global Saturation の W、'm.gain.0' = Midtones Gain の R)。
   * 損失: 表示の色を Oklab にした差 (見た目の差に近い。輝度と色味を同じ重さで)。opt.w: 色ごとの重み。opt.P0: 始めの値 (省くと既定)。
   * White Balance を動かすときは、毎回シーン線形から作業色空間へ移し直す (遅くなるので、動かさないときは前もって計算)。
   * 範囲の境は Shadows max < Highlights min − 0.05、Highlights max > Highlights min + 0.1 に保つ。返り値 { P, cost } */
  const OK1 = [0.4122214708, 0.5363325363, 0.0514459929, 0.2119034982, 0.6806995451, 0.1073969566, 0.0883024619, 0.2817188376, 0.6299787005];
  const OK2 = [0.2104542553, 0.7936177850, -0.0040720468, 1.9779984951, -2.4285922050, 0.4505937099, 0.0259040371, 0.7827717662, -0.8086757660];
  const lut2l = new Float64Array(4097); for (let i = 0; i <= 4096; i++) lut2l[i] = s2l(i / 4096);
  function oklab(c, o) { // 表示 sRGB (0..1) → Oklab
    const l = [0, 1, 2].map(i => { const v = c[i] <= 0 ? 0 : c[i] >= 1 ? 1 : c[i], f = v * 4096, j = Math.min(f | 0, 4095); return lut2l[j] + (lut2l[j + 1] - lut2l[j]) * (f - j); });
    const m = [0, 1, 2].map(i => Math.cbrt(OK1[i * 3] * l[0] + OK1[i * 3 + 1] * l[1] + OK1[i * 3 + 2] * l[2]));
    for (let i = 0; i < 3; i++) o[i] = OK2[i * 3] * m[0] + OK2[i * 3 + 1] * m[1] + OK2[i * 3 + 2] * m[2];
    return o;
  }
  const KLO = { temp: 2000, tint: -0.5, shMax: 0.01, hiMin: 0.1, hiMax: 1 }, KHI = { temp: 12000, tint: 0.5, shMax: 0.6, hiMin: 0.95, hiMax: 6 };
  const KSC = { temp: 1000, tint: 0.1, shMax: 0.1, hiMin: 0.1, hiMax: 0.5 }; // 1 単位の大きさ (数値微分の刻みと罰の尺度)
  /* opt.scale 'log': 中で解く変数の尺度をそろえる。掛け算の値 (Saturation / Contrast / Gamma / Gain) は対数 (0.15 = 1 単位)、
   * Offset は 0.05、色温度はミレッド (1e6 / K、20 = 1 単位)、Tint 0.05。数値微分の刻みと罰が、どの値でも同じくらいの効きになる */
  function keyAccLog(k) {
    const a = keyAcc(k), row = k.split('.')[1];
    const tf = k === 'temp' ? [v => 1e6 / v / 20, u => 1e6 / (u * 20)] : k === 'tint' ? [v => v / 0.05, u => u * 0.05] : k in KLO ? [v => v / a.sc, u => u * a.sc]
      : row === 'off' ? [v => v / 0.05, u => u * 0.05] : [v => Math.log(Math.max(v, 1e-3)) / 0.15, u => Math.exp(u * 0.15)];
    return { ...a, to: tf[0], from: tf[1] };
  }
  function keyAcc(k) { // 値の名前 → { get, set, lo, hi, id, sc, lam }
    if (k in KLO) return { get: P => P[k], set: (P, v) => { P[k] = v; }, lo: KLO[k], hi: KHI[k], id: DEF()[k], sc: KSC[k], lam: k === 'temp' || k === 'tint' ? 2e-8 : 1e-8 };
    const [r, row, c] = k.split('.'), ci = +c;
    return { get: P => P[r][row][ci], set: (P, v) => { P[r][row][ci] = v; }, lo: LO[row], hi: HI[row], id: row === 'off' ? 0 : 1, sc: row === 'off' ? 0.1 : 0.2, lam: r === 'g' ? 2e-8 : 1e-7 };
  }
  async function fitKeys(xs, ys, keys, opt = {}) {
    await getReady();
    const N = xs.length, S = new Float64Array(N * 3), B0 = new Float64Array(N * 3), TL = new Float64Array(N * 3), X = new Float64Array(N * 3), W = new Float64Array(N).fill(1);
    const s = [0, 0, 0], o = [0, 0, 0], t3 = [0, 0, 0];
    for (let i = 0; i < N; i++) { toScene(xs[i], s); fwd(s, o); oklab(ys[i], t3); for (let c = 0; c < 3; c++) { S[i * 3 + c] = s[c]; B0[i * 3 + c] = o[c]; X[i * 3 + c] = xs[i][c]; TL[i * 3 + c] = t3[c]; } }
    if (opt.w) { let m = 0; for (let i = 0; i < N; i++) m += opt.w[i]; for (let i = 0; i < N; i++) W[i] = Math.sqrt(opt.w[i] * N / m); }
    const P = opt.P0 ? validate(JSON.parse(JSON.stringify(opt.P0))) : DEF(), acc = keys.map(opt.scale === 'log' ? keyAccLog : keyAcc), wbFree = keys.some(k => k === 'temp' || k === 'tint');
    const A = new Float64Array(N * 3), a = [0, 0, 0], b = [0, 0, 0], g = [0, 0, 0], q = [0, 0, 0], L = [0, 0, 0];
    const prepA = () => { const M = m3(sRGB_2_AP1, wbMatrix(P.temp, P.tint)); for (let i = 0; i < N; i++) { s[0] = S[i * 3]; s[1] = S[i * 3 + 1]; s[2] = S[i * 3 + 2]; pre(s, M, a); A[i * 3] = a[0]; A[i * 3 + 1] = a[1]; A[i * 3 + 2] = a[2]; } };
    if (!wbFree) prepA();
    const forward = out => {
      if (wbFree) prepA(); const C = compileCC(P); let e = 0;
      for (let i = 0; i < N; i++) {
        a[0] = A[i * 3]; a[1] = A[i * 3 + 1]; a[2] = A[i * 3 + 2]; ccAll(a, C, b); post(b, g);
        for (let c = 0; c < 3; c++) { const v = X[i * 3 + c] + g[c] - B0[i * 3 + c]; q[c] = v < 0 ? 0 : v > 1 ? 1 : v; }
        oklab(q, L); for (let c = 0; c < 3; c++) { const r = (L[c] - TL[i * 3 + c]) * W[i]; out[i * 3 + c] = r; e += r * r; }
      }
      return e / (N * 3);
    };
    const order = () => { P.shMax = Math.min(P.shMax, P.hiMin - 0.05); if (P.shMax < KLO.shMax) { P.shMax = KLO.shMax; P.hiMin = Math.max(P.hiMin, P.shMax + 0.05); } P.hiMax = Math.max(P.hiMax, P.hiMin + 0.1); };
    const to = (k, v) => k.to ? k.to(v) : v / k.sc, from = (k, u) => k.from ? k.from(u) : u * k.sc;
    const n = acc.length, get = () => acc.map(k => to(k, k.get(P))), set = v => { acc.forEach((k, j) => k.set(P, Math.min(k.hi, Math.max(k.lo, from(k, v[j]))))); order(); };
    const id = acc.map(k => to(k, k.id)), lam = acc.map(k => k.lam * (opt.lamK ?? 1));
    const pen = v => v.reduce((r, x, j) => r + lam[j] * (x - id[j]) ** 2, 0);
    const res = new Float64Array(N * 3), r1 = new Float64Array(N * 3), J = new Float64Array(N * 3 * n), M = N * 3;
    let v = get(), mu = 1e-3, cost = forward(res) + pen(v);
    for (let it = 0; it < (opt.iters || 14); it++) {
      for (let j = 0; j < n; j++) { const h = 1e-3, w = v.slice(); w[j] += h; set(w); forward(r1); for (let i = 0; i < M; i++) J[i * n + j] = (r1[i] - res[i]) / h; }
      set(v);
      const H = new Float64Array(n * n), gv = new Float64Array(n);
      for (let i = 0; i < M; i++) { const ri = res[i], row = i * n; for (let p = 0; p < n; p++) { const jp = J[row + p]; if (jp === 0) continue; gv[p] += jp * ri; for (let k = p; k < n; k++) H[p * n + k] += jp * J[row + k]; } }
      for (let p = 0; p < n; p++) { gv[p] = gv[p] / M + lam[p] * (v[p] - id[p]); for (let k = p; k < n; k++) { H[p * n + k] /= M; H[k * n + p] = H[p * n + k]; } H[p * n + p] += lam[p]; }
      let dmax = 0; for (let p = 0; p < n; p++) dmax = Math.max(dmax, H[p * n + p]); for (let p = 0; p < n; p++) H[p * n + p] += 1e-6 * dmax; // ほとんど効かない値で解が飛ばないように
      let ok = false;
      for (let tries = 0; tries < 8 && !ok; tries++) {
        const d = solve(H, gv, n, mu), w = v.map((x, j) => x - d[j]); set(w); const c1 = forward(r1) + pen(get());
        if (c1 < cost) { v = get(); cost = c1; res.set(r1); mu = Math.max(mu / 3, 1e-7); ok = true; } else { mu *= 5; set(v); }
      }
      set(v); if (!ok) break;
      if (opt.onProgress) opt.onProgress(it); await new Promise(r => setTimeout(r));
    }
    set(v); return { P, cost };
  }
  // [R,G,B,W] を UE の画面と同じ見せ方に直す (効く値は変えない): 掛け算の値は最大の成分を W に移し、Offset は平均を W に移す
  function normalize(k, a) {
    const e = k === 'off' ? [a[0] + a[3], a[1] + a[3], a[2] + a[3]] : [a[0] * a[3], a[1] * a[3], a[2] * a[3]];
    if (k === 'off') { const w = (e[0] + e[1] + e[2]) / 3; return [e[0] - w, e[1] - w, e[2] - w, w]; }
    const w = Math.max(e[0], e[1], e[2]); return w > 1e-6 ? [e[0] / w, e[1] / w, e[2] / w, w] : [1, 1, 1, 0];
  }

  /* ---------- UE に貼るテキスト ---------- */
  const fv = a => `(X=${a[0].toFixed(6)},Y=${a[1].toFixed(6)},Z=${a[2].toFixed(6)},W=${a[3].toFixed(6)})`;
  function props(P) { // [プロパティ名, 値の文字列] の一覧 (FPostProcessSettings)
    const o = [['WhiteTemp', P.temp.toFixed(1)], ['WhiteTint', P.tint.toFixed(4)]];
    for (const r of RANGES) for (const k of ROWS) o.push(['Color' + UNAME[k] + RNAME[r], fv(P[r][k])]);
    o.push(['ColorCorrectionShadowsMax', P.shMax.toFixed(4)], ['ColorCorrectionHighlightsMin', P.hiMin.toFixed(4)], ['ColorCorrectionHighlightsMax', P.hiMax.toFixed(4)]);
    return o;
  }
  const settingsText = P => { const p = props(P); return '(' + p.map(([k]) => `bOverride_${k}=True`).join(',') + ',' + p.map(([k, v]) => `${k}=${v}`).join(',') + ')'; };
  const listText = P => props(P).map(([k, v]) => `${k} = ${v}`).join('\n');
  // Details パネルに貼る書式 (UE 5.9 の実機でコピーした中身と同じ形): {"Tagged":[["Settings.名前","値"],…]}。
  // カテゴリやグループの見出しを右クリック → Paste (または Shift + 左クリック)。名前の組がそのカテゴリ / グループと全部一致しないと貼れない。
  // which: 'temp' 'g' 's' 'm' 'h' = グループ 1 つ。カテゴリ全体 ('all') は Misc (Tone Curve Amount・LUT など) も書かないと貼れないので作らない
  // (ツールは UE にあってツールに無い項目に触らない)
  function detailsText(P, which = 'all') {
    const f6 = v => (+v).toFixed(6), v4 = a => `(X=${f6(a[0])},Y=${f6(a[1])},Z=${f6(a[2])},W=${f6(a[3])})`, o = [];
    const grp = r => { for (const k of ROWS) o.push(['Color' + UNAME[k] + RNAME[r], v4(P[r][k])]); if (r === 's') o.push(['ColorCorrectionShadowsMax', f6(P.shMax)]); if (r === 'h') o.push(['ColorCorrectionHighlightsMin', f6(P.hiMin)], ['ColorCorrectionHighlightsMax', f6(P.hiMax)]); };
    const temp = () => o.push(['TemperatureType', 'TEMP_WhiteBalance'], ['WhiteTemp', f6(P.temp)], ['WhiteTint', f6(P.tint)]);
    if (which === 'temp') temp(); else grp(which);
    return JSON.stringify({ Tagged: o.map(([k, v]) => ['Settings.' + k, v]) }, null, '\t');
  }
  function t3d(P, name = 'PPV_YTGrade') { // レベルのビューポートに貼ると PostProcessVolume ができる
    return `Begin Map
   Begin Level
      Begin Actor Class=/Script/Engine.PostProcessVolume Name=${name} Archetype="/Script/Engine.PostProcessVolume'/Script/Engine.Default__PostProcessVolume'"
         Begin Object Class=/Script/Engine.BrushComponent Name="BrushComponent0" Archetype="/Script/Engine.BrushComponent'/Script/Engine.Default__PostProcessVolume:BrushComponent0'"
         End Object
         Begin Object Name="BrushComponent0"
            RelativeLocation=(X=0.000000,Y=0.000000,Z=0.000000)
         End Object
         Settings=${settingsText(P)}
         bUnbound=True
         BrushComponent="BrushComponent0"
         RootComponent="BrushComponent0"
         ActorLabel="${name}"
      End Actor
   End Level
Begin Surface
End Surface
End Map
`;
  }
  // UE の Output Log (Cmd) に貼って Enter する 1 行の Python。Python Editor Script Plugin が要る (UE 5.9 の既定では無効)。
  // 対象: 選択中の Post Process Volume (複数可)。無ければレベルの PPV_YTGrade、それも無ければ Unbound で新しく作る (reset では作らない)。
  // ツールが持つ 26 項目だけを毎回全部書く: Temperature Type (= White Balance。Temp / Tint の意味を決める) + ホイール関係の 25 項目、値とオーバーライドのチェック。
  // それ以外 (Misc の Blue Correction・Expand Gamut・Tone Curve Amount・Scene Color Tint・LUT・Intensity、Film のトーンカーブ) は書かず、チェックも変えない。
  // 26 項目は毎回全部書くので、何度貼っても結果は同じ (前に貼った 26 項目の値やチェックは残らない)。1 回の Undo (Ctrl+Z) で戻る
  // 貼った後に UE の今のトーンマップの方式を読み、値を作った方式 (tm) と違えば Output Log に警告を出す (値は貼る。方式・Film・Misc は書かない):
  //   対象のボリュームの Tonemapping Method のチェック → 無ければ (または Project Default なら) r.DefaultFeature.TonemappingMethod、r.LUT.TonemappingMethod が 0 以上ならそれが最優先、
  //   ACES なら r.HDR.Aces.Version (1 = ACES 1.3、ほか = 2.0)。対象のボリュームでチェックの付いた Expand Gamut (Filmic では Film の 5 値・Tone Curve Amount・Blue Correction も) が
  //   既定と違えば警告。ほかの有効なボリュームやカメラが Tonemapping Method にチェックを入れていれば、名前と方式を出す (どれが効くかは見る位置と優先度で決まり、ここでは決められない)
  const pyCheck = tm => "G=u.SystemLibrary.get_console_variable_int_value;"
    + "ON=lambda s:s.get_editor_property('override_tonemapping_method');"
    + "NM=lambda s:(lambda o,t:('ACES '+('1.3' if G('r.HDR.Aces.Version')==1 else '2.0')) if (o==1 if o>=0 else (G('r.DefaultFeature.TonemappingMethod')==1 if 'DEFAULT' in t else 'ACES' in t)) else 'Filmic')(G('r.LUT.TonemappingMethod'),str(s.get_editor_property('tonemapping_method')).upper() if ON(s) else 'DEFAULT');"
    + "FD={'film_slope':.88,'film_toe':.55,'film_shoulder':.26,'film_black_clip':0,'film_white_clip':.04,'tone_curve_amount':1,'blue_correction':.6,'expand_gamut':1};"
    + "BAD=lambda s,n:[k+'='+str(round(s.get_editor_property(k),4)) for k in FD if (n=='Filmic' or k=='expand_gamut') and s.get_editor_property('override_'+k) and abs(s.get_editor_property(k)-FD[k])>1e-4];"
    + `WANT='${TM[tm].label}';`
    + "[(lambda l,s:(lambda n,b:(n!=WANT and u.log_warning('YT Grade: these values were made for the '+WANT+' tone mapper, but '+l+' renders with '+n+': the picture will not match the tool. Choose '+n+' in the tool (UE tone mapper) and send again, or change the Tonemapping Method here.'),b and u.log_warning('YT Grade: '+l+' has non-default '+', '.join(b)+'. The tool assumes the defaults, so the picture will differ.')))(NM(s),BAD(s,NM(s))))(a.get_actor_label(),a.get_editor_property('settings')) for a in V];"
    + "PS=lambda a:a.get_editor_property('settings') if isinstance(a,u.PostProcessVolume) else a.camera_component.get_editor_property('post_process_settings');"
    + "O=[a.get_actor_label()+' ('+NM(PS(a))+')' for a in S.get_all_level_actors() if a not in V and (a.get_editor_property('enabled') if isinstance(a,u.PostProcessVolume) else isinstance(a,u.CameraActor)) and ON(PS(a))];"
    + "O and u.log_warning('YT Grade: Tonemapping Method is also set by '+', '.join(O)+'. Where those apply, their method is used instead (values made for '+WANT+').');";
  const gradeStruct = (P, on) => { const p = [['TemperatureType', 'TEMP_WhiteBalance'], ...props(P)]; return '(' + p.map(([k]) => `bOverride_${k}=${on ? 'True' : 'False'}`).join(',') + ',' + p.map(([k, v]) => `${k}=${v}`).join(',') + ')'; };
  // 入れ先 (target): 省くと貼り付けと同じ (選択中 → 無ければ PPV_YTGrade → 無ければ新しく作る)。{ new: true } = 必ず新しく作る (名前は PPV_YTGrade、あれば PPV_YTGrade2…)、
  // { path } = そのパス (get_path_name) のボリュームだけ (無ければ何もしない)。Send to UE (橋渡し経由) が使う
  const pyStr = t => "'" + String(t).replace(/[^ -~]|['\\]/gu, c => '\\U' + c.codePointAt(0).toString(16).padStart(8, '0')) + "'"; // Python の文字列 (ASCII だけにする)
  const PPVS = "[a for a in S.get_all_level_actors() if isinstance(a,u.PostProcessVolume)";
  function pyBody(X, reset, tm, target) {
    const sel = !target ? `V=[a for a in S.get_selected_level_actors() if isinstance(a,u.PostProcessVolume)] or ${PPVS} and a.get_actor_label()=='PPV_YTGrade'];`
      : target.new ? 'V=[];' : `V=${PPVS} and a.get_path_name()==${pyStr(target.path)}];`;
    const spawn = reset || (target && !target.new) ? ''
      : !target ? "V=V or [(lambda n:(n.set_actor_label('PPV_YTGrade'),n.set_editor_property('unbound',True),n)[2])(S.spawn_actor_from_class(u.PostProcessVolume,u.Vector(0,0,0)))];"
      : "L=[a.get_actor_label() for a in S.get_all_level_actors()];V=[(lambda n:(n.set_actor_label(next(x for x in ['PPV_YTGrade']+['PPV_YTGrade%d'%i for i in range(2,9999)] if x not in L)),n.set_editor_property('unbound',True),n)[2])(S.spawn_actor_from_class(u.PostProcessVolume,u.Vector(0,0,0)))];";
    return 'import unreal as u;S=u.get_editor_subsystem(u.EditorActorSubsystem);'
      + sel
      + `T=u.ScopedEditorTransaction('YT Grade: ${reset ? 'reset' : 'paste'} color grading');T.__enter__();`
      + spawn
      + `X='${X}';W=lambda a:(a.modify(),(s:=a.get_editor_property('settings')).import_text(X),a.set_editor_property('settings',s));[W(a) for a in V];T.__exit__(None,None,None);`
      + (reset ? '' : pyCheck(tm))
      + `u.log('YT Grade: ${reset ? 'reset color grading on' : `wrote 26 color grading values (made for ${TM[tm].label}) to`} '+(', '.join(a.get_actor_label() for a in V) or 'nothing (select a Post Process Volume)'))`;
  }
  const pyText = (P, tm = METHOD) => 'py ' + pyBody(gradeStruct(P, true), false, TM[tm] ? tm : 'filmic'); // tm: 値を作った方式 (省くと今の方式)
  const pyResetText = () => 'py ' + pyBody(gradeStruct(DEF(), false), true);
  /* ---------- Send to UE: 橋渡し (bridge/ue_bridge.py) 経由で UE の Remote Execution に送る Python ----------
   * 貼り付けの 1 行と同じ中身 (同じ 26 項目・同じ警告・1 回の Undo) に、入れ先と、結果を 1 行の JSON で返す print を足したもの。先頭の "py " は付けない。
   * 橋渡しは中継するだけで、値も Python もここでしか作らない */
  const PYMARK = 'YTGRADE_RESULT ';
  const pySendText = (P, tm = METHOD, target = { new: true }) => pyBody(gradeStruct(P, true), false, TM[tm] ? tm : 'filmic', target)
    + `;import json;print('${PYMARK}'+json.dumps({'wrote':[[a.get_actor_label(),a.get_path_name()] for a in V]}))`;
  // 今のレベルの Post Process Volume の一覧 (読むだけ)
  const pyListText = () => 'import unreal as u,json;S=u.get_editor_subsystem(u.EditorActorSubsystem);E=list(S.get_selected_level_actors());W=u.get_editor_subsystem(u.UnrealEditorSubsystem).get_editor_world();'
    + `print('${PYMARK}'+json.dumps({'level':W.get_name() if W else '','volumes':[{'label':a.get_actor_label(),'path':a.get_path_name(),'unbound':bool(a.get_editor_property('unbound')),'enabled':bool(a.get_editor_property('enabled')),'priority':float(a.get_editor_property('priority')),'selected':a in E} for a in S.get_all_level_actors() if isinstance(a,u.PostProcessVolume)]}))`;
  // 橋渡しの /v1/run の答え ({success, output:[{type, output}]}) を読む: data = 上の JSON、warnings / errors = UE のログの黄色 / 赤の行
  function pyResult(res) {
    const o = { ok: !!(res && res.success), data: null, warnings: [], errors: [] };
    for (const e of (res && res.output) || []) for (const l of String(e.output || '').split(/\r?\n/)) {
      const t = l.trim(), i = t.indexOf(PYMARK); if (!t) continue;
      if (i >= 0) { try { o.data = JSON.parse(t.slice(i + PYMARK.length)); } catch (_) { } }
      else if (/warning/i.test(e.type)) o.warnings.push(t.replace(/^YT Grade:\s*/, '').replace(/^[a-z]/, c => c.toUpperCase()));
      else if (/error/i.test(e.type)) o.errors.push(t);
    }
    if (!o.ok && !o.errors.length && res && res.result && res.result !== 'None') o.errors.push(String(res.result));
    return o;
  }

  /* ---------- 映像に掛けるための近似: カーブ → 行列 → カーブ (→ 行列 → カーブ) ----------
   * YouTube の iframe には SVG フィルタしか掛けられないので、正確な変換をこの形に最小二乗で近似する (Adam、解析的な勾配)。
   * 層: curve = RGB 別の折れ線 (K 点、入力は 0..1 に切る)、mat = 3x4。SVG の各段と同じく段ごとに 0..1 に切る。 */
  const K = 17;
  function chainNew(stages = 3) { const L = []; for (let i = 0; i < stages; i++) L.push(i % 2 === 0 ? { t: 'c', v: Float64Array.from({ length: 3 * K }, (_, j) => (j % K) / (K - 1)) } : { t: 'm', v: Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]) }); return { L, adam: null }; }
  function chainApply(ch, x, o) {
    let a = x[0], b = x[1], c = x[2];
    for (const l of ch.L) {
      if (l.t === 'c') { a = pw(l.v, 0, a); b = pw(l.v, K, b); c = pw(l.v, 2 * K, c); }
      else { const v = l.v, na = v[0] * a + v[1] * b + v[2] * c + v[3], nb = v[4] * a + v[5] * b + v[6] * c + v[7], nc = v[8] * a + v[9] * b + v[10] * c + v[11]; a = na < 0 ? 0 : na > 1 ? 1 : na; b = nb < 0 ? 0 : nb > 1 ? 1 : nb; c = nc < 0 ? 0 : nc > 1 ? 1 : nc; }
    }
    o[0] = a; o[1] = b; o[2] = c; return o;
  }
  const pw = (v, off, x) => { const f = (x < 0 ? 0 : x > 1 ? 1 : x) * (K - 1), i = Math.min(f | 0, K - 2), t = f - i; return v[off + i] + (v[off + i + 1] - v[off + i]) * t; };
  // xs / ys: Float64Array (N*3)。iters 回だけ進める (続きから再開できる)。返り値は平均絶対誤差 (0-255)
  function chainFit(ch, xs, ys, iters, lr = 0.004) {
    const N = xs.length / 3, L = ch.L, nL = L.length;
    if (!ch.adam) ch.adam = { m: L.map(l => new Float64Array(l.v.length)), s: L.map(l => new Float64Array(l.v.length)), t: 0 };
    const G = L.map(l => new Float64Array(l.v.length)), act = new Float64Array((nL + 1) * 3), d = [0, 0, 0], AD = ch.adam;
    for (let it = 0; it < iters; it++) {
      for (const g of G) g.fill(0);
      for (let n = 0; n < N; n++) {
        act[0] = xs[n * 3]; act[1] = xs[n * 3 + 1]; act[2] = xs[n * 3 + 2];
        for (let li = 0; li < nL; li++) {
          const l = L[li], v = l.v, a = act[li * 3], b = act[li * 3 + 1], c = act[li * 3 + 2], o = (li + 1) * 3;
          if (l.t === 'c') { act[o] = pw(v, 0, a); act[o + 1] = pw(v, K, b); act[o + 2] = pw(v, 2 * K, c); }
          else { act[o] = v[0] * a + v[1] * b + v[2] * c + v[3]; act[o + 1] = v[4] * a + v[5] * b + v[6] * c + v[7]; act[o + 2] = v[8] * a + v[9] * b + v[10] * c + v[11]; }
        }
        for (let c = 0; c < 3; c++) d[c] = act[nL * 3 + c] - ys[n * 3 + c];
        for (let li = nL - 1; li >= 0; li--) {
          const l = L[li], v = l.v, g = G[li], i0 = li * 3;
          if (l.t === 'c') {
            for (let c = 0; c < 3; c++) { const x = act[i0 + c], xc = x < 0 ? 0 : x > 1 ? 1 : x, f = xc * (K - 1), i = Math.min(f | 0, K - 2), t = f - i, o = c * K + i; g[o] += d[c] * (1 - t); g[o + 1] += d[c] * t; d[c] = (x <= 0 || x >= 1) ? 0 : d[c] * (v[o + 1] - v[o]) * (K - 1); }
          } else {
            const a = act[i0], b = act[i0 + 1], c2 = act[i0 + 2], d0 = d[0], d1 = d[1], d2 = d[2];
            g[0] += d0 * a; g[1] += d0 * b; g[2] += d0 * c2; g[3] += d0; g[4] += d1 * a; g[5] += d1 * b; g[6] += d1 * c2; g[7] += d1; g[8] += d2 * a; g[9] += d2 * b; g[10] += d2 * c2; g[11] += d2;
            d[0] = v[0] * d0 + v[4] * d1 + v[8] * d2; d[1] = v[1] * d0 + v[5] * d1 + v[9] * d2; d[2] = v[2] * d0 + v[6] * d1 + v[10] * d2;
          }
        }
      }
      AD.t++; const b1 = 0.9, b2 = 0.999, c1 = 1 - b1 ** AD.t, c2 = 1 - b2 ** AD.t;
      for (let li = 0; li < nL; li++) { const v = L[li].v, g = G[li], m = AD.m[li], s = AD.s[li]; for (let j = 0; j < v.length; j++) { const gj = g[j] / N; m[j] = b1 * m[j] + (1 - b1) * gj; s[j] = b2 * s[j] + (1 - b2) * gj * gj; v[j] -= lr * (m[j] / c1) / (Math.sqrt(s[j] / c2) + 1e-8); } if (L[li].t === 'c') for (let j = 0; j < v.length; j++) v[j] = v[j] < 0 ? 0 : v[j] > 1 ? 1 : v[j]; }
    }
    let e = 0; const o = [0, 0, 0], x = [0, 0, 0];
    for (let n = 0; n < N; n++) { x[0] = xs[n * 3]; x[1] = xs[n * 3 + 1]; x[2] = xs[n * 3 + 2]; chainApply(ch, x, o); for (let c = 0; c < 3; c++) e += Math.abs(o[c] - ys[n * 3 + c]); }
    return e / (N * 3) * 255;
  }

  window.UEG = { DEF, validate, isIdentity, regIdentity, eff, normalize, compile, scene, fit, fitKeys, oklab, get ready() { return getReady(); }, setMethod, method: () => METHOD, TM, post, toScene, wbMatrix, props, settingsText, listText, t3d, detailsText, pyText, pyResetText, pySendText, pyListText, pyResult, chainNew, chainApply, chainFit, ROWS, RANGES, UNAME, RNAME, LO, HI, K, s2l, l2s };
})();
