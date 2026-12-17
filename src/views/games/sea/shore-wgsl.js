/* 近岸解析涌浪（文档「近岸涌浪」）：相位场、破碎判据、剖面曲线、白水、薄水膜。
 * 依赖 G0_DECL（F、linSamp、dirMapTex）、COMMON_WGSL、TERRAIN_WGSL。
 */
export const SHORE_WGSL = /* wgsl */`
struct ShoreOut {
  off: f32,        // 沿浪向的水平位移（m，岸侧为正）
  y: f32,          // 高度（m）
  foam: f32,       // 白水
  b: f32,          // 破碎进度：<0 未碎，0..1 正在卷，>1 已成涌潮
  wBore: f32,
  H: f32,          // 浪高
  lam: f32,
  u: f32,          // 局部相位 [-0.5, 0.5]，0 在波峰
  xi: f32,         // 位移后的局部坐标（相对波峰，岸侧为正）
  toe: f32,
  clearFace: f32,  // 清澈浪面遮罩
  roller: f32,     // 白浪滚筒遮罩
  Xc: f32,
  Xi: f32,
  dir: vec2f,
  exposure: f32,
  k: f32,          // 近岸总开关 smoothstep(26, 13, depth)
  along: f32,
  sShore: f32,     // 岸线处的相位（薄水膜时钟）
  s: f32,          // 相位场
  Hb: f32,
  crest: f32,      // 离波峰的水平距离（岸侧为正）
};

/* 有限水深色散：浅水退化为 sqrt(g·d)，深水退化为 g·T/2π */
fn swellSpeed(d: f32, T: f32) -> f32 {
  let dd = max(d, 0.6);
  var c = sqrt(GRAV * dd);
  var k = TAU / (c * T);
  for (var i = 0; i < 4; i = i + 1) {
    c = GRAV * T / TAU * tanh(k * dd);
    k = TAU / (c * T);
  }
  return c;
}

fn shoreWave(xz: vec2f, depthIn: f32) -> ShoreOut {
  var o: ShoreOut;
  let duv = dirUV(xz);
  let dEdge = min(min(duv.x, 1.0 - duv.x), min(duv.y, 1.0 - duv.y));
  let inDir = smoothstep(0.0, 0.04, dEdge);   // 方向贴图只覆盖 380 m，出了范围涌浪淡出（否则贴图平铺会出假浪）
  let dm = textureSampleLevel(dirMapTex, linSamp, duv, 0.0);
  let dir = normalize(dm.xy + vec2f(1e-5, 0.0));
  let dirPerp = vec2f(-dir.y, dir.x);
  let along = dot(xz, dirPerp);
  let across = -dm.w;                       // 离岸坐标：岸线处为 0，向海为负
  let d = max(depthIn, 0.0);
  let T = F.shore.x;
  let lam = swellSpeed(d, T) * T;
  // 沿岸不均匀：五个正弦叠加 + 沙坝强度
  let wob = sin(along * 0.035 + 0.4) * 0.07 + sin(along * 0.066 + 1.7) * 0.035
          + sin(along * 0.121 + 3.1) * 0.022 + sin(along * 0.233 + 5.3) * 0.011 + barK(along) * 0.045;
  let s = F.camPos.w / T - across / lam + wob;
  let m = floor(s + 0.5);
  let u = s - m;
  let n = 0.5 + 0.5 * sin(along * 0.041 + 2.3) * sin(along * 0.017 + 0.9 + sin(along * 0.007) * 1.7);
  let A0 = F.shore.y * (1.0 - F.shore.z * 0.5 + F.shore.z * n);
  let A = A0 * (1.0 - 0.5 * smoothstep(0.32, 0.5, abs(u)));   // 波谷处平滑交接
  // 破碎判据（Green 定律 + 破碎指标）
  let db = pow(A * 3.556 / F.shore2.x, 0.8);
  let b = (db - d) / (db * F.shore2.y);
  let shoal = pow(10.0 / clamp(d, 0.35, 10.0), 0.25);
  // 浅水增水不能把波高抬到超过水深的一半（否则内浪带冒出成排"冰块状"平顶丘）
  let Ash = min(A * shoal, max(d, 0.02) * 0.4);
  // 剖面参数
  let p = mix(1.0, 3.0, smoothstep(-2.5, 0.0, b));
  let meanP = 1.0 / sqrt((p + 0.25) * PI);
  let crestPeak = 1.0 + smoothstep(-1.0, 0.3, b) * 0.12;
  let yc = Ash * 2.0 * (1.0 - meanP) * crestPeak;
  let yt = Ash * -2.0 * meanP * crestPeak;
  let H = yc - yt;
  let wBore = smoothstep(0.85, 1.35, b);
  let Xi = H * 0.8;
  let Hb = min(H * 0.45, d * 0.38) * (smoothstep(0.0, 0.3, d) * 0.7 + 0.3);
  let ycB = mix(yc, yt * 0.6 + Hb, wBore);
  let ytB = mix(yt, yt * 0.6, wBore);
  let Xc = mix(0.0, Xi - Hb * 0.55, wBore) * smoothstep(0.03, 0.3, Hb);
  let Wt = mix(H * mix(0.25, 0.55, smoothstep(0.1, 0.9, b)), Hb * 0.6 + 0.08, wBore);
  // 未碎剖面：峰前相位倾斜
  let skew = smoothstep(-3.0, 0.0, b) * 0.55;
  let phi = u - skew * (1.0 - cos(u * TAU)) / TAU;
  let c = max((cos(phi * TAU) + 1.0) * 0.5, 0.0);
  let yPre = Ash * 2.0 * (pow(c, p) - meanP) * crestPeak;
  let Q = smoothstep(-3.0, 0.0, b) * 0.25 + 0.1;
  let xPre = sin(u * TAU) * Ash * Q;
  // 卷碎 / 涌潮剖面
  let uf = 0.09;
  let th = clamp(-u / uf, 0.0, 1.0) * 1.5707963;
  let fx = mix(1.0 - cos(th), sin(th), wBore);
  let fy = mix(1.0 - sin(th), cos(th), wBore);
  let xi = -u * lam;
  var xCurl: f32; var yCurl: f32;
  if (u < 0.0) {
    if (u > -uf) {
      xCurl = Xc + Wt * fx + u * lam;
      yCurl = ytB + (ycB - ytB) * fy;
    } else {
      xCurl = Xc + Wt * smoothstep(-0.5, -uf, u) + u * lam;
      yCurl = ytB;
    }
  } else {
    let cosBack = ytB + (ycB - ytB) * (cos(u * TAU) + 1.0) * 0.5;
    let boreBack = ytB + (ycB - ytB) * exp(u * -7.0);
    xCurl = Xc + u * lam;
    yCurl = mix(cosBack, boreBack, wBore);
  }
  // 卷曲段（b∈[-0.35,1.35]）的水平位移 x→x+off 在卷碎→涌潮的过渡里不是单调映射，会把顶点折出
// "玻璃碎片/扇形拉丝"；只在未碎前保留很小的峰前倾斜 xPre，破碎后水面改为 xz 上的单值高度场。
  let wC = smoothstep(-0.35, 0.25, b) * F.mat2.w;
  let off = xPre * (1.0 - wBore);
  let y = mix(yPre, yCurl, wC);
  let xid = xi + off;
  // 白水
  let landed = smoothstep(0.86, 0.99, b);
  let spread = clamp((b - 0.9) / 0.45, 0.0, 1.0);
  let reach = Xi * 0.25 + spread * (Xi * 0.9 + 1.0);
  let impact = landed * ss(reach, reach * 0.6, abs(xid - Xi)) * (1.0 - smoothstep(1.4, 1.9, b));
  let sf = clamp(-u / uf, 0.0, 1.0);
  let kf = (1.0 - sf) * 0.45;
  let onFace = select(0.0, 1.0, u < 0.0 && u > -uf);
  let faceFill = smoothstep(kf + 0.9, kf + 1.08, b) * onFace;
  let toe = Xc + Wt;
  // ahead 只在滚筒前沿之外（xid > toe）有值；behind 只在滚筒之后（xid <= toe）有值。
  // 原先写成 exp(-3*max(xid-toe,0)) 不判符号：xid<toe 时 max(...)=0 → exp(0)=1，整个波周期后半段全是白水，
  // 内浪带变成一片泡沫板。
  var ahead = 0.0;
  var behind = 0.0;
  if (xid > toe) { ahead = exp(-3.0 * (xid - toe)) * wBore; }
  else { behind = exp(-16.0 * max(Xc - xid, 0.0) / lam) * wBore; }
  let roller = max(max(faceFill * 0.75, ahead), behind);
  // impact（浪落点的整片白水）压低并只在破碎点附近出现，避免内浪带被涂成一整块白板
  let foam = clamp(max(roller, impact * 0.45), 0.0, 1.0);
  let k = smoothstep(26.0, 13.0, depthIn) * inDir;
  o.off = off * k;
  o.y = y * k;
  o.foam = foam * k;
  o.b = b; o.wBore = wBore; o.H = H * k; o.lam = lam; o.u = u; o.xi = xid;
  o.toe = toe; o.roller = roller * k; o.Xc = Xc; o.Xi = Xi; o.dir = dir;
  o.exposure = dm.z; o.k = k; o.along = along; o.sShore = F.camPos.w / T + wob; o.Hb = Hb; o.s = s;
  o.clearFace = wC * onFace * (1.0 - foam) * k;
  o.crest = xid;
  return o;
}

/* 薄水膜（swash）：有上下冲程的跑高 */
struct Swash { y: f32, thick: f32, inland: f32, vel: f32 };
fn swashAt(depth: f32, sShore: f32, H: f32) -> Swash {
  var o: Swash;
  let up = ${0.4};
  let down = ${0.55};
  let over = F.shore2.z;
  let tau = fract(sShore / (up + down));
  let RhMax = F.shore.w * (0.55 + 0.45 * H / (F.shore.y * 2.0));
  var Rt: f32; var dR: f32;
  if (tau < up) {
    let a = PI * tau / (2.0 * up);
    Rt = RhMax * sin(a);
    dR = RhMax * cos(a) * PI / (2.0 * up);
  } else {
    let q = (tau - up) / down;
    Rt = RhMax * (1.0 - smoothstep(0.0, 1.0, q));
    dR = -RhMax * 6.0 * q * (1.0 - q) / down;
  }
  let off = -depth / ${0.066};                    // 离岸距离（按滩面坡度换算）
  let inland = Rt / ${0.066} - off;
  o.inland = inland;
  o.vel = dR / ${0.066};
  if (inland > -over) {
    // 水膜厚度有上限（几毫米到 12 cm）：前沿处平滑起坡，越靠后越接近满厚；
    // 用 smoothstep 而不是线性截断，避免顶点网格上出现台阶/尖刺
    let ramp = clamp((inland + over) / (over * 3.0), 0.0, 1.0);
    o.thick = 0.004 + 0.046 * ramp * ramp * (3.0 - 2.0 * ramp);
  } else {
    o.thick = 0.0;
  }
  o.y = o.thick;
  return o;
}

/* 沿 x 站位向岸搜索第 k 道正在破碎的浪峰（波峰处相位为整数） */
struct CrestHit { xz: vec2f, ok: f32 };
fn crestSearch(stationX: f32, k: i32) -> CrestHit {
  var o: CrestHit;
  o.xz = vec2f(stationX, 0.0);
  o.ok = 0.0;
  let seaLevel = F.extra2.x;
  var z = -150.0;
  var p = vec2f(stationX, z);
  var sw = shoreWave(p, seaLevel - terrainHeight(p));
  var prevS = sw.s;
  var prevZ = z;
  var found = 0;
  for (var i = 0; i < 78; i = i + 1) {
    z += 2.0;
    p = vec2f(stationX, z);
    sw = shoreWave(p, seaLevel - terrainHeight(p));
    let m = floor(prevS);
    if (floor(sw.s) != m) {
      var lo = prevZ;
      var hi = z;
      for (var b = 0; b < 8; b = b + 1) {
        let mid = (lo + hi) * 0.5;
        let pm = vec2f(stationX, mid);
        if (shoreWave(pm, seaLevel - terrainHeight(pm)).s > m) { lo = mid; } else { hi = mid; }
      }
      let cz = (lo + hi) * 0.5;
      let cp = vec2f(stationX, cz);
      let c = shoreWave(cp, seaLevel - terrainHeight(cp));
      if (c.b > 0.25 && c.b < 1.3 && c.k > 0.5) {
        if (found == k) { o.xz = cp; o.ok = 1.0; return o; }
        found += 1;
      }
    }
    prevS = sw.s;
    prevZ = z;
  }
  return o;
}

/* 折射光线是否会从浪背穿出去（薄浪尖透光）：返回沿光线到浪峰的距离，深水返回 1e4 */
fn shoreCrestPath(xz: vec2f, depth: f32, tv: vec3f) -> f32 {
  if (depth >= 6.0) { return 1e4; }
  let sw = shoreWave(xz, depth);
  if (sw.b > 0.85 || sw.u > 0.0) { return 1e4; }
  let along = max(dot(tv.xz, sw.dir), 0.05);
  return max(-sw.u, 0.0) * sw.lam / along;
}
`;
