import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";

/** 箱庭風のチルトシフト（上下をぼかし、焦点帯だけくっきり）。方向ごとに 1 パス。 */
function tiltShift(dir: [number, number]): ShaderPass {
  return new ShaderPass({
    uniforms: {
      tDiffuse: { value: null },
      uDir: { value: new THREE.Vector2(...dir) },
      uFocus: { value: 0.46 }, // 画面の縦位置（0 = 下）
      uBand: { value: 0.2 }, // くっきり帯の半幅
      uAmount: { value: 2.4 },
      uRes: { value: new THREE.Vector2(1, 1) },
    },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `
      uniform sampler2D tDiffuse; uniform vec2 uDir; uniform float uFocus, uBand, uAmount; uniform vec2 uRes; varying vec2 vUv;
      void main(){
        float d = abs(vUv.y - uFocus);
        float k = smoothstep(uBand, uBand + 0.34, d);
        vec2 px = uDir * uAmount * k / uRes;
        vec4 c = texture2D(tDiffuse, vUv) * 0.2270270270;
        c += (texture2D(tDiffuse, vUv + px * 1.3846153846) + texture2D(tDiffuse, vUv - px * 1.3846153846)) * 0.3162162162;
        c += (texture2D(tDiffuse, vUv + px * 3.2307692308) + texture2D(tDiffuse, vUv - px * 3.2307692308)) * 0.0702702703;
        gl_FragColor = c;
      }`,
  });
}

/** やさしい色調補正（ふんわり持ち上げ、ほんのり暖色、ふちを淡く）。OutputPass の前に HDR のまま当てる。 */
function grade(): ShaderPass {
  return new ShaderPass({
    uniforms: { tDiffuse: { value: null } },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `
      uniform sampler2D tDiffuse; varying vec2 vUv;
      void main(){
        vec4 c = texture2D(tDiffuse, vUv);
        float l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
        c.rgb = mix(vec3(l), c.rgb, 1.12);                 // 彩度をほんの少し上げる
        c.rgb += vec3(0.012, 0.006, 0.02) * (1.0 - l);     // 影にラベンダーを差す
        c.rgb *= mix(vec3(1.0), vec3(1.04, 1.0, 0.95), 0.5);
        vec2 q = vUv - 0.5;
        float v = smoothstep(0.35, 0.95, length(q * vec2(1.0, 1.1)));
        c.rgb = mix(c.rgb, c.rgb * vec3(0.93, 0.88, 1.0), v * 0.5);
        gl_FragColor = c;
      }`,
  });
}

export interface Post {
  composer: EffectComposer;
  setSize(w: number, h: number, pr: number): void;
  render(): void;
}

export function makePost(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): Post {
  const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, target);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.32, 0.7, 1.25);
  composer.addPass(bloom);
  const tsH = tiltShift([1, 0]);
  const tsV = tiltShift([0, 1]);
  composer.addPass(tsH);
  composer.addPass(tsV);
  composer.addPass(grade());
  composer.addPass(new OutputPass());
  return {
    composer,
    setSize(w, h, pr) {
      composer.setPixelRatio(pr);
      composer.setSize(w, h);
      for (const p of [tsH, tsV]) (p.uniforms.uRes.value as THREE.Vector2).set(w * pr, h * pr);
    },
    render() {
      composer.render();
    },
  };
}
