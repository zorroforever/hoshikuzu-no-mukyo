import * as THREE from "three";

/** 柔らかい2段の影（MToon 風）。明部／影部をなめらかな smoothstep でつなぐ 1D グラデーション。 */
function makeGradient(): THREE.DataTexture {
  const w = 32;
  const data = new Uint8Array(w * 4);
  for (let i = 0; i < w; i++) {
    const x = i / (w - 1);
    const t = THREE.MathUtils.smoothstep(x, 0.42, 0.6); // 0 = 影, 1 = 光
    const mid = THREE.MathUtils.smoothstep(x, 0.2, 0.4); // 影の中のもう一段
    const v = 0.5 + 0.18 * mid + 0.32 * t;
    data[i * 4 + 0] = Math.round(255 * v);
    data[i * 4 + 1] = Math.round(255 * Math.min(1, v * 0.97));
    data[i * 4 + 2] = Math.round(255 * Math.min(1, v * 1.0 + 0.02));
    data[i * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, w, 1, THREE.RGBAFormat);
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}
const GRADIENT = makeGradient();

/**
 * キャラ用：影をはっきり（光・中間・影の 3 段）、影の色は青紫よりのやわらかい色にして、のっぺり見えないようにする。
 * 段のさかいはなめらかなまま（ジャギーが出ない）。
 */
function makeCharGradient(): THREE.DataTexture {
  const w = 64;
  const data = new Uint8Array(w * 4);
  const shade: [number, number, number] = [0.6, 0.53, 0.74]; // 影
  const mid: [number, number, number] = [0.84, 0.79, 0.92]; // 中間
  for (let i = 0; i < w; i++) {
    const x = i / (w - 1);
    const t = THREE.MathUtils.smoothstep(x, 0.5, 0.62); // 影 → 中間
    const u = THREE.MathUtils.smoothstep(x, 0.7, 0.8); // 中間 → 光
    for (let c = 0; c < 3; c++) {
      const v = shade[c] + (mid[c] - shade[c]) * t + (1 - mid[c]) * u;
      data[i * 4 + c] = Math.round(255 * Math.min(1, v));
    }
    data[i * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, w, 1, THREE.RGBAFormat);
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}
export const CHAR_GRADIENT = makeCharGradient();

export interface ToonOpts {
  color: THREE.ColorRepresentation;
  map?: THREE.Texture | null;
  rim?: THREE.ColorRepresentation | null; // 淡いパステルのリムライト
  rimPower?: number;
  rimStrength?: number;
  vertexColors?: boolean;
  emissive?: THREE.ColorRepresentation;
  emissiveIntensity?: number;
  side?: THREE.Side;
  transparent?: boolean;
  alphaTest?: number;
  /** 影のつけ方（省略すると背景と同じ 2 段）。 */
  gradient?: THREE.Texture;
}

/** MeshToonMaterial にリムライトを足したもの。テカリ（スペキュラー）なし。 */
export function toon(o: ToonOpts): THREE.MeshToonMaterial {
  const m = new THREE.MeshToonMaterial({
    color: o.color,
    map: o.map ?? null,
    gradientMap: o.gradient ?? GRADIENT,
    vertexColors: o.vertexColors ?? false,
    side: o.side ?? THREE.FrontSide,
    transparent: o.transparent ?? false,
    alphaTest: o.alphaTest ?? 0,
  });
  if (o.emissive !== undefined) {
    m.emissive = new THREE.Color(o.emissive);
    m.emissiveIntensity = o.emissiveIntensity ?? 1;
  }
  const rim = new THREE.Color(o.rim === undefined ? "#ffd9ec" : (o.rim ?? "#000000"));
  const strength = o.rim === null ? 0 : (o.rimStrength ?? 0.42);
  const power = o.rimPower ?? 2.6;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uRimColor = { value: rim };
    sh.uniforms.uRimStrength = { value: strength };
    sh.uniforms.uRimPower = { value: power };
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform vec3 uRimColor;\nuniform float uRimStrength;\nuniform float uRimPower;")
      .replace(
        "#include <opaque_fragment>",
        `{
          float fres = pow(1.0 - clamp(dot(normalize(normal), normalize(vViewPosition)), 0.0, 1.0), uRimPower);
          outgoingLight += uRimColor * smoothstep(0.0, 0.9, fres) * uRimStrength * 0.55;
        }
        #include <opaque_fragment>`,
      );
  };
  m.customProgramCacheKey = () => `toon-rim-${strength}-${power}-${rim.getHexString()}`;
  return m;
}

/** キャラ用のトゥーン材質（影が 3 段ではっきり）。 */
export function toonChar(o: ToonOpts): THREE.MeshToonMaterial {
  return toon({ ...o, gradient: CHAR_GRADIENT });
}

const OUTLINE_CACHE = new Map<string, THREE.MeshBasicMaterial>();

/** 裏面押し出しのアウトライン用マテリアル（法線方向に thickness だけ膨らませる）。 */
export function outlineMaterial(color: THREE.ColorRepresentation = "#5a3f58", thickness = 0.012): THREE.MeshBasicMaterial {
  const key = `${new THREE.Color(color).getHexString()}-${thickness}`;
  const hit = OUTLINE_CACHE.get(key);
  if (hit) return hit;
  const m = new THREE.MeshBasicMaterial({ color, side: THREE.BackSide });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
       transformed += normalize(normal) * ${thickness.toFixed(4)};`,
    );
  };
  m.customProgramCacheKey = () => "outline-" + key;
  OUTLINE_CACHE.set(key, m);
  return m;
}

/** メッシュにアウトライン用の子（裏面押し出し）を付ける。 */
export function addOutline(mesh: THREE.Mesh, color: THREE.ColorRepresentation = "#5a3f58", thickness = 0.012): void {
  const o = new THREE.Mesh(mesh.geometry, outlineMaterial(color, thickness));
  o.name = "outline";
  o.castShadow = false;
  o.receiveShadow = false;
  mesh.add(o);
}

/** 影を落とす／受けるトゥーンのメッシュ。 */
export function toonMesh(geo: THREE.BufferGeometry, mat: THREE.Material, outline: false | number = false, outlineColor = "#5a3f58"): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = true;
  m.receiveShadow = true;
  if (outline !== false) addOutline(m, outlineColor, outline);
  return m;
}
