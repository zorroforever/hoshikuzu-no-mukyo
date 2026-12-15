import * as THREE from "three";
import { rng } from "./noise";

export const HORIZON = new THREE.Color("#ffe1da"); // クリーム〜ピンク
export const ZENITH = new THREE.Color("#a9b8f2"); // 淡い空色
export const LAVENDER = new THREE.Color("#d6c4f4");

/** グラデーションの空（天頂：空色 → ラベンダー → 地平線：クリームピンク。太陽の方向はやわらかく光る）。 */
export function makeSky(sunDir: THREE.Vector3): THREE.Mesh {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uZenith: { value: ZENITH },
      uMid: { value: LAVENDER },
      uHorizon: { value: HORIZON },
      uSun: { value: sunDir.clone().normalize() },
    },
    vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `
      varying vec3 vDir; uniform vec3 uZenith, uMid, uHorizon, uSun;
      void main(){
        float h = clamp(vDir.y, -0.2, 1.0);
        vec3 c = mix(uHorizon, uMid, smoothstep(0.0, 0.32, h));
        c = mix(c, uZenith, smoothstep(0.25, 0.85, h));
        float s = max(dot(normalize(vDir), uSun), 0.0);
        c += vec3(1.0, 0.86, 0.68) * (pow(s, 6.0) * 0.28 + pow(s, 120.0) * 0.8);
        c = mix(c, uHorizon, smoothstep(0.0, -0.2, vDir.y));
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(200, 32, 16), mat);
  m.name = "Sky";
  return m;
}

/** ふわふわの雲（球をいくつか寄せたもの）。 */
export function makeClouds(): THREE.Group {
  const g = new THREE.Group();
  const r = rng(11);
  const mat = new THREE.MeshBasicMaterial({ color: "#fffafc", fog: false, transparent: true, opacity: 0.92 });
  const shade = new THREE.MeshBasicMaterial({ color: "#f3dff3", fog: false, transparent: true, opacity: 0.9 });
  for (let i = 0; i < 9; i++) {
    const c = new THREE.Group();
    const n = 5 + Math.floor(r() * 4);
    for (let k = 0; k < n; k++) {
      const s = 5 + r() * 6;
      const lump = new THREE.Mesh(new THREE.SphereGeometry(s, 16, 12), mat);
      lump.scale.y = 0.62;
      lump.position.set((k - n / 2) * 6 + r() * 3, r() * 3, (r() - 0.5) * 4);
      c.add(lump);
      const under = new THREE.Mesh(new THREE.SphereGeometry(s * 0.9, 14, 10), shade);
      under.scale.y = 0.5;
      under.position.set(lump.position.x, lump.position.y - s * 0.35, lump.position.z);
      c.add(under);
    }
    const a = (i / 9) * Math.PI * 2 + r() * 0.5;
    const d = 130 + r() * 30;
    c.position.set(Math.cos(a) * d, 38 + r() * 25, Math.sin(a) * d);
    c.lookAt(0, c.position.y, 0);
    c.userData.drift = 0.01 + r() * 0.015;
    g.add(c);
  }
  g.userData.update = (t: number) => {
    g.children.forEach((c, i) => (c.position.x += Math.sin(t * 0.02 + i) * 0.002));
  };
  return g;
}

function starSprite(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.25, "rgba(255,255,255,0.65)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  // 十字のきらめき
  g.strokeStyle = "rgba(255,255,255,0.8)";
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(32, 6);
  g.lineTo(32, 58);
  g.moveTo(6, 32);
  g.lineTo(58, 32);
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** 星屑：淡い金色と水色の光の粒が、プレイヤーの周りをゆっくり舞う。 */
export function makeStardust(count = 260): THREE.Points & { tick(t: number, center: THREE.Vector3): void } {
  const r = rng(77);
  const base = new Float32Array(count * 3);
  const pos = new Float32Array(count * 3);
  const col = new Float32Array(count * 3);
  const phase = new Float32Array(count);
  const gold = new THREE.Color(1.9, 1.5, 0.75);
  const aqua = new THREE.Color(0.9, 1.5, 1.9);
  for (let i = 0; i < count; i++) {
    base[i * 3] = (r() - 0.5) * 22;
    base[i * 3 + 1] = r() * 5.5 + 0.2;
    base[i * 3 + 2] = (r() - 0.5) * 22;
    phase[i] = r() * 100;
    const c = r() < 0.55 ? gold : aqua;
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  const mat = new THREE.PointsMaterial({
    size: 0.24,
    map: starSprite(),
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    sizeAttenuation: true,
    opacity: 0.9,
  });
  const pts = new THREE.Points(geo, mat) as unknown as THREE.Points & { tick(t: number, center: THREE.Vector3): void };
  pts.frustumCulled = false;
  pts.tick = (t, center) => {
    for (let i = 0; i < count; i++) {
      const p = phase[i];
      const x = base[i * 3] + Math.sin(t * 0.21 + p) * 0.8 + t * 0.03;
      const y = base[i * 3 + 1] + Math.sin(t * 0.33 + p * 1.7) * 0.4;
      const z = base[i * 3 + 2] + Math.cos(t * 0.18 + p) * 0.8;
      // プレイヤーの周り 11 の箱の中でくるくる巻き戻す
      pos[i * 3] = center.x + ((((x - center.x) % 22) + 33) % 22) - 11;
      pos[i * 3 + 1] = y;
      pos[i * 3 + 2] = center.z + ((((z - center.z) % 22) + 33) % 22) - 11;
    }
    geo.attributes.position.needsUpdate = true;
  };
  return pts;
}
