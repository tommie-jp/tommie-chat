import { NullEngine, Scene, TransformNode, type Mesh, type StandardMaterial } from "@babylonjs/core";
import { beforeEach, describe, expect, it } from "vitest";
import { AvatarStands, SELF_AVATAR_ID } from "../src/AvatarStand";

describe("AvatarStands (アバターの足元の五角形)", () => {
    let scene: Scene;
    let stands: AvatarStands;

    beforeEach(() => {
        scene = new Scene(new NullEngine());
        stands = new AvatarStands(scene);
    });

    const create = (id: string): Mesh[] => stands.create(id, new TransformNode("root_" + id, scene)).getChildMeshes() as Mesh[];
    const colors = (meshes: Mesh[]): (string | undefined)[] => meshes.map((m) => (m.material as StandardMaterial | null)?.diffuseColor.toHexString());

    it("自分の五角形は赤、ほかの人の五角形は水色にする", () => {
        expect(colors(create(SELF_AVATAR_ID))).toEqual(["#FF0000", "#FF0000"]);
        expect(colors(create("other"))).toEqual(["#66BFF2", "#66BFF2"]);
    });

    it("1 人の五角形を片付けても、残りの人とあとから来た人の色は消えない", () => {
        const stay = create("stay");
        for (const mesh of create("leave")) {
            stands.disposeMaterial(mesh);
            mesh.dispose();
        }

        expect(colors(stay)).toEqual(["#66BFF2", "#66BFF2"]);
        expect(colors(create("later"))).toEqual(["#66BFF2", "#66BFF2"]);
    });

    it("五角形のほかの材質 (名札など) は片付ける", () => {
        const [mesh] = create("other");
        const own = mesh.material!.clone("own")!;
        mesh.material = own;

        stands.disposeMaterial(mesh);

        expect(scene.materials).not.toContain(own);
    });
});
