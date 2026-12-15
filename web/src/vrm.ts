/** VRM（VRoid など）のキャラ読み込み。`?vrm=/models/heroine.vrm` を付けて開くと、ヒロインがこのモデルに置き換わる。 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRMLoaderPlugin, VRMUtils, type VRM } from "@pixiv/three-vrm";
import type { Character } from "./characters";

export async function loadVrmCharacter(url: string): Promise<Character> {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  const gltf = await loader.loadAsync(url);
  const vrm = gltf.userData.vrm as VRM;
  VRMUtils.removeUnnecessaryVertices(gltf.scene);
  VRMUtils.rotateVRM0(vrm); // VRM0 は +Z 向きなので 180° 回す（VRM1 では何もしない）
  vrm.scene.traverse((o) => {
    o.castShadow = true;
    o.receiveShadow = true;
    o.frustumCulled = false;
  });
  const root = new THREE.Group();
  root.add(vrm.scene);
  const h = vrm.humanoid;
  return {
    root,
    focus: new THREE.Vector3(0, 0.8, 0),
    update(dt, t, speed) {
      // 待機：腕を少し下ろし、呼吸でわずかに揺れる
      const l = h.getNormalizedBoneNode("leftUpperArm");
      const r = h.getNormalizedBoneNode("rightUpperArm");
      if (l) l.rotation.z = 1.2 + Math.sin(t * 1.8) * 0.02;
      if (r) r.rotation.z = -1.2 - Math.sin(t * 1.8) * 0.02;
      vrm.expressionManager?.setValue("blink", Math.max(0, Math.sin(t * 2.1) - 0.97) * 33);
      void speed;
      vrm.update(dt);
    },
  };
}
