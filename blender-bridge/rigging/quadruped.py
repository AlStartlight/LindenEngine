# SPDX-License-Identifier: GPL-3.0-or-later
#
# Quadruped (four-legged animal) armature generation, skinning and
# procedural locomotion clips for Linden Engine.
# Copyright (C) 2026 Linden Engine Contributors

import math
import bpy
from mathutils import Vector


# ---------------------------------------------------------------------------
# Armature
# ---------------------------------------------------------------------------

def _lerp(a, b, t):
    return a + (b - a) * t


def create_quadruped_armature(
    name="QuadrupedArmature",
    height=0.85,
    width=0.37,
    depth=1.4,
    base_z=0.0,
    center_x=0.0,
    center_y=0.0,
    facing="negative_y",
):
    """
    Builds an animal armature fitted to a model's bounding box.

    Conventions (Blender axes, Z up):
      * ``facing="negative_y"`` is the Blender character convention (front = -Y).
        Use ``"positive_y"`` for models authored facing +Y (for example a GLB
        re-rig of a fox that looks along +Y).
      * The rig has a 3-segment tail, 4 legs with 3 segments each and optional
        ear bones.  Every bone is named after the standard quadruped convention
        documented in docs/specs/SPEC-Blender-Character-Rigging-Animation.md.
      * The armature object stays at the world origin so the mesh keeps its
        placement; the bone heads are offset by center_x / center_y / base_z.
    """
    if facing not in ("negative_y", "positive_y"):
        raise ValueError("facing must be 'negative_y' or 'positive_y'")
    f = 1.0 if facing == "positive_y" else -1.0

    half_depth = depth * 0.5
    front = center_y + f * half_depth
    back = center_y - f * half_depth

    # The middle of the depth is the torso; the front 30% is the neck/head and
    # the rear 35% is the tail (fox/cat/dog proportions, works for most animals).
    body_front = front - f * 0.30 * depth
    body_back = back + f * 0.35 * depth
    body_len = max(0.05, abs(body_front - body_back))

    hips_y = body_back + f * body_len * 0.20
    spine_y = body_back + f * body_len * 0.50
    chest_y = body_back + f * body_len * 0.80
    neck_y = body_front
    head_y = body_front + f * 0.12 * depth
    snout_y = front - f * 0.03 * depth
    ear_y = head_y - f * 0.12 * body_len
    leg_front_y = body_front - f * 0.05 * body_len
    leg_hind_y = body_back + f * 0.30 * body_len

    z_hips = base_z + height * 0.50
    z_spine = base_z + height * 0.54
    z_chest = base_z + height * 0.58
    z_neck = base_z + height * 0.62
    z_head = base_z + height * 0.70
    z_snout = base_z + height * 0.60
    z_shoulder = base_z + height * 0.55
    z_elbow = base_z + height * 0.30
    z_wrist = base_z + height * 0.08
    z_knee = base_z + height * 0.28
    z_hock = base_z + height * 0.09
    z_paw = base_z + height * 0.02
    z_ear_base = base_z + height * 0.74
    z_ear_tip = base_z + height * 0.98
    z_tail_base = base_z + height * 0.48
    z_tail_mid = base_z + height * 0.40
    z_tail_tip = base_z + height * 0.30

    leg_x = width * 0.28
    ear_x = width * 0.25
    paw_len = height * 0.06

    armature_data = bpy.data.armatures.new(name=name)
    armature_obj = bpy.data.objects.new(name=name, object_data=armature_data)
    bpy.context.scene.collection.objects.link(armature_obj)

    bpy.context.view_layer.objects.active = armature_obj
    for o in bpy.context.view_layer.objects:
        o.select_set(False)
    armature_obj.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bones = armature_data.edit_bones

    def add_bone(bone_name, head, tail, parent=None, connected=False, deform=True):
        b = bones.new(bone_name)
        b.head = Vector(head)
        b.tail = Vector(tail)
        b.use_deform = deform
        if parent is not None:
            b.parent = parent
            if connected:
                b.use_connect = True
        return b

    root = add_bone("Root", (center_x, center_y, base_z), (center_x, center_y, base_z + height * 0.10), deform=False)

    hips = add_bone("Hips", (center_x, hips_y, z_hips), (center_x, spine_y, z_spine), parent=root)
    spine = add_bone("Spine", (center_x, spine_y, z_spine), (center_x, chest_y, z_chest), parent=hips, connected=True)
    chest = add_bone("Chest", (center_x, chest_y, z_chest), (center_x, neck_y, z_neck), parent=spine, connected=True)
    neck = add_bone("Neck", (center_x, neck_y, z_neck), (center_x, head_y, z_head), parent=chest, connected=True)
    head = add_bone("Head", (center_x, head_y, z_head), (center_x, snout_y, z_snout), parent=neck, connected=True)

    # Three tail bones give overlap / follow-through (secondary motion).
    tail_span = back - body_back
    t1 = add_bone(
        "Tail.01",
        (center_x, body_back, z_tail_base),
        (center_x, body_back + tail_span * 0.35, _lerp(z_tail_base, z_tail_mid, 0.5)),
        parent=hips,
    )
    t2 = add_bone(
        "Tail.02",
        t1.tail,
        (center_x, body_back + tail_span * 0.68, z_tail_mid),
        parent=t1,
        connected=True,
    )
    t3 = add_bone("Tail.03", t2.tail, (center_x, back - f * 0.02 * depth, z_tail_tip), parent=t2, connected=True)

    # Ears sit on the head and can twitch independently.
    for side, sign in (("L", 1.0), ("R", -1.0)):
        add_bone(
            "Ear.%s" % side,
            (center_x + sign * ear_x, ear_y, z_ear_base),
            (center_x + sign * ear_x, ear_y + f * 0.02 * depth, z_ear_tip),
            parent=head,
        )

    # Legs: FrontUpper/FrontLower/FrontPaw and HindUpper/HindLower/HindPaw.
    for side, sign in (("L", 1.0), ("R", -1.0)):
        x = center_x + sign * leg_x
        front_upper = add_bone(
            "FrontUpper.%s" % side,
            (x, leg_front_y, z_shoulder),
            (x, leg_front_y, z_elbow),
            parent=chest,
        )
        front_lower = add_bone(
            "FrontLower.%s" % side,
            front_upper.tail,
            (x, leg_front_y, z_wrist),
            parent=front_upper,
            connected=True,
        )
        add_bone(
            "FrontPaw.%s" % side,
            front_lower.tail,
            (x, leg_front_y + f * paw_len, z_paw),
            parent=front_lower,
            connected=True,
        )

        hind_upper = add_bone(
            "HindUpper.%s" % side,
            (x, leg_hind_y, z_hips),
            (x, leg_hind_y + f * 0.01 * depth, z_knee),
            parent=hips,
        )
        hind_lower = add_bone(
            "HindLower.%s" % side,
            hind_upper.tail,
            (x, leg_hind_y - f * 0.01 * depth, z_hock),
            parent=hind_upper,
            connected=True,
        )
        add_bone(
            "HindPaw.%s" % side,
            hind_lower.tail,
            (x, leg_hind_y + f * paw_len, z_paw),
            parent=hind_lower,
            connected=True,
        )

    bpy.ops.object.mode_set(mode="OBJECT")
    armature_obj.show_in_front = True
    return armature_obj


# ---------------------------------------------------------------------------
# Skinning
# ---------------------------------------------------------------------------

_SIDE_CENTRAL = ("Hips", "Spine", "Chest", "Neck", "Head", "Tail.01", "Tail.02", "Tail.03")
_LIMB_BONES = (
    "FrontUpper.L", "FrontLower.L", "FrontPaw.L",
    "FrontUpper.R", "FrontLower.R", "FrontPaw.R",
    "HindUpper.L", "HindLower.L", "HindPaw.L",
    "HindUpper.R", "HindLower.R", "HindPaw.R",
    "Ear.L", "Ear.R",
)


def _point_segment_distance(p, a, b):
    ab = b - a
    denom = ab.length_squared
    if denom <= 1e-12:
        return (p - a).length
    t = (p - a).dot(ab) / denom
    t = max(0.0, min(1.0, t))
    return (p - (a + ab * t)).length


def bind_quadruped_meshes(meshes, armature_obj, rig_type="quadruped", rig_mapping=None):
    """
    Skins meshes to the quadruped armature.

    Automatic heat weights fail on the common "assembled from primitives" animal
    built in Blender (or re-imported from GLB loose parts), so the fallback is a
    deterministic smooth distance skin.  Vertices are weighted by distance to the
    rest-pose bone segments, with limbs restricted to their own left/right side
    so weights never bleed across the body.  Mechanical rigs keep rigid bone
    parenting exactly like the biped rig.
    """
    if not meshes or not armature_obj:
        return

    if rig_type == "mechanical_biped" and rig_mapping:
        # Mechanical parts should not stretch; reuse the rigid binding path.
        from .armature import bind_meshes_to_armature
        bind_meshes_to_armature(meshes, armature_obj, rig_type=rig_type, rig_mapping=rig_mapping)
        return

    armature_obj.data.pose_position = "REST"
    bpy.context.view_layer.update()

    # Bone segments in armature space.
    segments = {}
    for bone in armature_obj.data.bones:
        if not bone.use_deform:
            continue
        if bone.name not in _SIDE_CENTRAL and bone.name not in _LIMB_BONES:
            continue
        segments[bone.name] = (bone.head_local.copy(), bone.tail_local.copy())

    inv_arm = armature_obj.matrix_world.inverted()
    for obj in meshes:
        # Clear previous weights so re-rigging is idempotent.
        obj.vertex_groups.clear()
        groups = {name: obj.vertex_groups.new(name=name) for name in segments}
        matrix = inv_arm @ obj.matrix_world

        for vertex in obj.data.vertices:
            p = matrix @ vertex.co
            candidates = []
            for bone_name, (a, b) in segments.items():
                if bone_name.endswith(".L") and p.x < -1e-5:
                    continue
                if bone_name.endswith(".R") and p.x > 1e-5:
                    continue
                d = _point_segment_distance(p, a, b)
                candidates.append((d, bone_name))
            candidates.sort(key=lambda item: item[0])
            nearest = candidates[:3]
            # Inverse-distance weights: smooth at joints, stable at ends.
            eps = 0.004
            raw = [(name, 1.0 / ((d + eps) ** 4)) for d, name in nearest]
            total = sum(w for _, w in raw) or 1.0
            for name, w in raw:
                weight = w / total
                if weight >= 0.02:
                    groups[name].add([vertex.index], weight, "REPLACE")

        # Parent to the armature and add the deform modifier.
        obj.parent = armature_obj
        obj.matrix_parent_inverse = armature_obj.matrix_world.inverted()
        modifier = next((m for m in obj.modifiers if m.type == "ARMATURE" and m.object == armature_obj), None)
        if modifier is None:
            modifier = obj.modifiers.new("Armature", "ARMATURE")
            modifier.object = armature_obj

    armature_obj.data.pose_position = "POSE"
    bpy.context.view_layer.update()


# ---------------------------------------------------------------------------
# Locomotion clips
# ---------------------------------------------------------------------------

def _f(cls, v):
    """Shorthand for creating a .L/.R bone name."""
    return "%s.%s" % (cls, v)


def generate_quadruped_locomotion_actions(armature_obj, actions=None, height=0.85):
    """
    Generates procedural keyframes for quadruped locomotion.

    Clips: Idle, Walk, Run, Jump_Start, Fall, Land, Crouch_Idle, Crouch_Walk, Attack.
    The motion is sampled from smooth curves (diagonal trot for Run, lateral
    four-beat walk for Walk) so the legs, spine, head, tail and ears move with
    phase offsets instead of rigidly following the root.

    Note on bone axes (Blender, front = -Y by default, Z up):
      * Down-pointing leg bones: +rotX swings the paw backwards, -rotX forwards.
      * Forward-pointing spine/tail bones: +rotX pitches the tip up.
      * +rotZ yaws a forward/backward-pointing bone to the character's left.
      * Hips location: local Y is along the body (forward), local Z is vertical
        (for a Hips bone running along the animal's length).
    """
    # Imported here to keep the module usable when Blender imports only rigging.
    from .locomotion import insert_bone_key, ensure_animation_data, stash_action, reset_pose

    if actions is None:
        actions = ["idle", "walk", "run", "jump", "fall", "land", "crouch_idle", "crouch_walk", "attack"]
    actions_lower = {a.lower() for a in actions}
    scale = max(0.35, height / 0.85)

    # Facing is encoded in the rig itself (the armature bones point one way or
    # the other).  We derive it from the Head bone's rest direction.
    head = armature_obj.data.bones.get("Head")
    facing = 1.0
    if head is not None:
        facing = 1.0 if (head.tail_local.y - head.head_local.y) >= 0 else -1.0

    # ------------------------------------------------------------------ helpers
    def set_rot(frame, bone, rx=0.0, ry=0.0, rz=0.0):
        insert_bone_key(armature_obj, bone, frame, rot_deg=(rx, ry, rz))

    def set_loc(frame, bone, x=0.0, y=0.0, z=0.0):
        insert_bone_key(armature_obj, bone, frame, loc=(x, y, z))

    def leg_pose(side, front, phase, stride, bend_extra, bend_base, paw_lift=0.0):
        """Returns rotations for a 3-segment leg at a gait phase."""
        upper_cls = "FrontUpper" if front else "HindUpper"
        lower_cls = "FrontLower" if front else "HindLower"
        paw_cls = "FrontPaw" if front else "HindPaw"
        upper = facing * stride * math.sin(phase)
        # Knee/elbow flexes only while the leg travels forward (swing).
        swing = max(0.0, math.cos(phase))
        lower = -facing * (bend_base + bend_extra * swing)
        paw = -0.65 * (upper + lower) + facing * paw_lift * swing
        return (
            (_f(upper_cls, side), upper),
            (_f(lower_cls, side), lower),
            (_f(paw_cls, side), paw),
        )

    def tail_wave(frame, phase, sway=6.0, lift=4.0, speed=1.0, base_lift=0.0):
        for i, amp_mul in ((1, 0.6), (2, 0.9), (3, 1.0)):
            lag = 0.55 * i
            rz = sway * amp_mul * math.sin(phase * speed - lag)
            rx = base_lift + lift * (0.3 + 0.35 * i) * (0.5 + 0.5 * math.sin(phase * speed - lag - 0.6))
            set_rot(frame, "Tail.%02d" % i, rx=rx, rz=rz)

    def ears(frame, back=0.0, twitch=0.0, phase=0.0):
        for side, sign in (("L", 1.0), ("R", -1.0)):
            set_rot(frame, "Ear.%s" % side, rx=back + sign * twitch * math.sin(phase * 2.0), rz=sign * twitch)

    fps = 30.0

    def loop_frames(frames, step):
        values = list(range(1, frames + 1, step))
        if values[-1] != frames:
            values.append(frames)
        return values

    # ------------------------------------------------------------------- Idle
    if "idle" in actions_lower:
        action = bpy.data.actions.new("Idle")
        ensure_animation_data(armature_obj).action = action
        frames = 60
        for frame in loop_frames(frames, 3):
            p = 2.0 * math.pi * (frame - 1) / (frames - 1)
            breathe = math.sin(p)
            sway = math.sin(p)
            # Weight shift left/right, breathing and a slow head look-around.
            set_loc(frame, "Hips", z=0.004 * scale * breathe)
            set_rot(frame, "Hips", rx=0.6 * breathe, ry=1.2 * sway)
            set_rot(frame, "Spine", rx=-0.8 * breathe, rz=1.0 * sway)
            set_rot(frame, "Chest", rx=0.5 * breathe, rz=-0.8 * sway)
            set_rot(frame, "Neck", rx=2.0 * math.sin(p + 1.0), rz=-4.0 * sway)
            set_rot(frame, "Head", rx=-2.0 * breathe, ry=2.5 * math.sin(p + 0.7), rz=6.0 * sway)
            tail_wave(frame, p, sway=8.0, lift=2.0, speed=1.0, base_lift=2.0)
            ears(frame, back=-2.0, twitch=2.0, phase=p)
            for side in ("L", "R"):
                set_rot(frame, _f("FrontUpper", side), rx=0.0)
                set_rot(frame, _f("HindUpper", side), rx=0.0)
                set_rot(frame, _f("FrontLower", side), rx=-facing * 6.0)
                set_rot(frame, _f("HindLower", side), rx=-facing * 8.0)
                set_rot(frame, _f("FrontPaw", side), rx=facing * 4.0)
                set_rot(frame, _f("HindPaw", side), rx=facing * 6.0)
        stash_action(armature_obj, action)

    # ------------------------------------------------------------------- Walk
    if "walk" in actions_lower:
        action = bpy.data.actions.new("Walk")
        ensure_animation_data(armature_obj).action = action
        frames = 28
        # Lateral four-beat walk: LH -> LF -> RH -> RF.
        phases = {"Hind.L": 0.0, "Front.L": 0.25, "Hind.R": 0.5, "Front.R": 0.75}
        for frame in loop_frames(frames, 2):
            p = 2.0 * math.pi * (frame - 1) / (frames - 1)
            set_loc(frame, "Hips", z=-0.006 * scale * math.cos(2.0 * p))
            set_rot(frame, "Hips", rx=-1.0, ry=1.5 * math.sin(p), rz=3.0 * math.sin(p))
            set_rot(frame, "Spine", rx=-1.5, rz=-1.5 * math.sin(p))
            set_rot(frame, "Chest", rz=-2.0 * math.sin(p + 0.4))
            set_rot(frame, "Neck", rx=1.5, rz=2.0 * math.sin(p + 0.5))
            set_rot(frame, "Head", rx=1.0 + 1.2 * math.cos(2.0 * p), rz=2.0 * math.sin(p + 0.9))
            for leg, off in phases.items():
                front = leg.startswith("Front")
                side = leg.split(".")[1]
                phase = p + off * 2.0 * math.pi
                stride = 24.0 if front else 27.0
                bend_extra = 34.0 if front else 30.0
                bend_base = 5.0 if front else 9.0
                for bone, angle in leg_pose(side, front, phase, stride, bend_extra, bend_base):
                    set_rot(frame, bone, rx=angle)
            tail_wave(frame, p, sway=7.0, lift=3.0, base_lift=3.0)
            ears(frame, back=1.0, twitch=1.0, phase=p)
        stash_action(armature_obj, action)

    # -------------------------------------------------------------------- Run
    if "run" in actions_lower:
        action = bpy.data.actions.new("Run")
        ensure_animation_data(armature_obj).action = action
        frames = 18
        # Diagonal trot: FL + HR in phase, FR + HL half a cycle later.
        phases = {"Front.L": 0.0, "Hind.R": 0.0, "Front.R": 0.5, "Hind.L": 0.5}
        for frame in range(1, frames + 1):
            p = 2.0 * math.pi * (frame - 1) / (frames - 1)
            # Body rises in the suspension phase, dips when the diagonal pair lands.
            set_loc(frame, "Hips", z=0.014 * scale * math.cos(2.0 * p) - 0.02 * scale)
            set_rot(frame, "Hips", rx=-7.0 + 2.0 * math.cos(2.0 * p), ry=2.5 * math.sin(p), rz=5.0 * math.sin(p))
            set_rot(frame, "Spine", rx=-5.0 + 3.0 * math.cos(2.0 * p), rz=-3.0 * math.sin(p))
            set_rot(frame, "Chest", rx=3.0, rz=-4.0 * math.sin(p + 0.3))
            set_rot(frame, "Neck", rx=8.0, rz=3.0 * math.sin(p + 0.6))
            set_rot(frame, "Head", rx=5.0 + 2.0 * math.cos(2.0 * p), rz=2.0 * math.sin(p))
            for leg, off in phases.items():
                front = leg.startswith("Front")
                side = leg.split(".")[1]
                phase = p + off * 2.0 * math.pi
                stride = 42.0 if front else 46.0
                bend_extra = 56.0 if front else 52.0
                bend_base = 9.0 if front else 15.0
                for bone, angle in leg_pose(side, front, phase, stride, bend_extra, bend_base, paw_lift=10.0):
                    set_rot(frame, bone, rx=angle)
            tail_wave(frame, p, sway=5.0, lift=8.0, base_lift=8.0)
            ears(frame, back=12.0, twitch=1.0, phase=p)
        stash_action(armature_obj, action)

    # -------------------------------------------------------------- Jump_Start
    if "jump" in actions_lower:
        action = bpy.data.actions.new("Jump_Start")
        ensure_animation_data(armature_obj).action = action
        # (frame, hips_z, body pitch, leg swing, bend, tail lift, ear back)
        poses = (
            (1, 0.0, 0.0, 0.0, 8.0, 3.0, 0.0),
            (4, -0.16 * scale, -4.0, -18.0, 46.0, -4.0, 6.0),
            (7, -0.20 * scale, -7.0, -26.0, 58.0, -8.0, 12.0),
            (10, 0.07 * scale, 3.0, 18.0, 4.0, 18.0, 18.0),
            (12, 0.10 * scale, 6.0, 28.0, 0.0, 22.0, 20.0),
        )
        for frame, hz, pitch, swing, bend, tail, ear in poses:
            set_loc(frame, "Hips", z=hz)
            set_rot(frame, "Hips", rx=pitch)
            set_rot(frame, "Spine", rx=pitch * 0.5)
            set_rot(frame, "Chest", rx=pitch * 0.3)
            set_rot(frame, "Neck", rx=-pitch * 0.7)
            set_rot(frame, "Head", rx=-pitch * 0.5)
            for side in ("L", "R"):
                for front, x_off in ((True, 0.0), (False, 0.0)):
                    upper = "FrontUpper" if front else "HindUpper"
                    lower = "FrontLower" if front else "HindLower"
                    paw = "FrontPaw" if front else "HindPaw"
                    set_rot(frame, _f(upper, side), rx=facing * swing)
                    set_rot(frame, _f(lower, side), rx=-facing * bend)
                    set_rot(frame, _f(paw, side), rx=facing * (bend * 0.45 - swing * 0.5))
            for i in (1, 2, 3):
                set_rot(frame, "Tail.%02d" % i, rx=tail * (0.6 + 0.3 * i), rz=0.0)
            ears(frame, back=ear)
        stash_action(armature_obj, action)

    # ------------------------------------------------------------------- Fall
    if "fall" in actions_lower:
        action = bpy.data.actions.new("Fall")
        ensure_animation_data(armature_obj).action = action
        for frame in loop_frames(24, 3):
            p = 2.0 * math.pi * (frame - 1) / 23.0
            set_loc(frame, "Hips", z=0.006 * scale * math.sin(p))
            set_rot(frame, "Hips", rx=-4.0 + 1.5 * math.sin(p))
            set_rot(frame, "Spine", rx=2.0)
            set_rot(frame, "Chest", rx=2.0)
            set_rot(frame, "Neck", rx=6.0, rz=2.0 * math.sin(p))
            set_rot(frame, "Head", rx=4.0)
            for side in ("L", "R"):
                set_rot(frame, _f("FrontUpper", side), rx=facing * 18.0)
                set_rot(frame, _f("FrontLower", side), rx=-facing * 20.0)
                set_rot(frame, _f("FrontPaw", side), rx=facing * 2.0)
                set_rot(frame, _f("HindUpper", side), rx=-facing * 14.0)
                set_rot(frame, _f("HindLower", side), rx=-facing * 24.0)
                set_rot(frame, _f("HindPaw", side), rx=facing * 16.0)
            tail_wave(frame, p, sway=4.0, lift=6.0, base_lift=12.0)
            ears(frame, back=14.0, twitch=2.0, phase=p)
        stash_action(armature_obj, action)

    # ------------------------------------------------------------------- Land
    if "land" in actions_lower:
        action = bpy.data.actions.new("Land")
        ensure_animation_data(armature_obj).action = action
        poses = (
            (1, 0.0, 0.0, 0.0, 8.0, 3.0),
            (3, -0.15 * scale, -5.0, -16.0, 48.0, -3.0),
            (6, -0.10 * scale, -3.0, -10.0, 35.0, 1.0),
            (10, 0.0, 0.0, 0.0, 8.0, 3.0),
        )
        for frame, hz, pitch, swing, bend, tail in poses:
            set_loc(frame, "Hips", z=hz)
            set_rot(frame, "Hips", rx=pitch)
            set_rot(frame, "Spine", rx=pitch * 0.6)
            set_rot(frame, "Chest", rx=pitch * 0.3)
            set_rot(frame, "Neck", rx=-pitch * 0.5)
            set_rot(frame, "Head", rx=-pitch * 0.4)
            for side in ("L", "R"):
                for front in (True, False):
                    upper = "FrontUpper" if front else "HindUpper"
                    lower = "FrontLower" if front else "HindLower"
                    paw = "FrontPaw" if front else "HindPaw"
                    set_rot(frame, _f(upper, side), rx=facing * swing)
                    set_rot(frame, _f(lower, side), rx=-facing * bend)
                    set_rot(frame, _f(paw, side), rx=facing * bend * 0.4)
            for i in (1, 2, 3):
                set_rot(frame, "Tail.%02d" % i, rx=tail * (0.5 + 0.25 * i))
            ears(frame, back=2.0)
        stash_action(armature_obj, action)

    # ------------------------------------------------------------ Crouch_Idle
    if "crouch_idle" in actions_lower:
        action = bpy.data.actions.new("Crouch_Idle")
        ensure_animation_data(armature_obj).action = action
        for frame in loop_frames(45, 4):
            p = 2.0 * math.pi * (frame - 1) / 44.0
            breathe = math.sin(p)
            set_loc(frame, "Hips", z=-0.09 * scale + 0.004 * scale * breathe)
            set_rot(frame, "Hips", rx=-3.0)
            set_rot(frame, "Spine", rx=2.0)
            set_rot(frame, "Chest", rx=1.5)
            set_rot(frame, "Neck", rx=12.0, rz=1.5 * math.sin(p))
            set_rot(frame, "Head", rx=6.0)
            for side in ("L", "R"):
                set_rot(frame, _f("FrontUpper", side), rx=-facing * 34.0)
                set_rot(frame, _f("FrontLower", side), rx=-facing * 62.0)
                set_rot(frame, _f("FrontPaw", side), rx=facing * 34.0)
                set_rot(frame, _f("HindUpper", side), rx=facing * 30.0)
                set_rot(frame, _f("HindLower", side), rx=-facing * 66.0)
                set_rot(frame, _f("HindPaw", side), rx=facing * 28.0)
            tail_wave(frame, p, sway=4.0, lift=1.5, speed=1.0, base_lift=-2.0)
            ears(frame, back=4.0, twitch=1.5, phase=p)
        stash_action(armature_obj, action)

    # ------------------------------------------------------------ Crouch_Walk
    if "crouch_walk" in actions_lower:
        action = bpy.data.actions.new("Crouch_Walk")
        ensure_animation_data(armature_obj).action = action
        frames = 30
        phases = {"Hind.L": 0.0, "Front.L": 0.25, "Hind.R": 0.5, "Front.R": 0.75}
        for frame in loop_frames(frames, 2):
            p = 2.0 * math.pi * (frame - 1) / (frames - 1)
            set_loc(frame, "Hips", z=-0.085 * scale - 0.004 * scale * math.cos(2.0 * p))
            set_rot(frame, "Hips", rx=-3.0, rz=2.5 * math.sin(p))
            set_rot(frame, "Spine", rx=1.5, rz=-1.0 * math.sin(p))
            set_rot(frame, "Chest", rz=-1.5 * math.sin(p))
            set_rot(frame, "Neck", rx=12.0, rz=1.5 * math.sin(p))
            set_rot(frame, "Head", rx=6.0)
            for leg, off in phases.items():
                front = leg.startswith("Front")
                side = leg.split(".")[1]
                phase = p + off * 2.0 * math.pi
                if front:
                    upper = -facing * 34.0 + facing * 14.0 * math.sin(phase)
                    lower = -facing * (62.0 + 18.0 * max(0.0, math.cos(phase)))
                    paw = facing * 30.0 - 0.6 * (upper + facing * 34.0 + lower + facing * 62.0)
                else:
                    upper = facing * 30.0 + facing * 16.0 * math.sin(phase)
                    lower = -facing * (66.0 + 16.0 * max(0.0, math.cos(phase)))
                    paw = facing * 26.0 - 0.6 * (upper - facing * 30.0 + lower + facing * 66.0)
                prefix = "Front" if front else "Hind"
                set_rot(frame, _f(prefix + "Upper", side), rx=upper)
                set_rot(frame, _f(prefix + "Lower", side), rx=lower)
                set_rot(frame, _f(prefix + "Paw", side), rx=paw)
            tail_wave(frame, p, sway=4.0, lift=1.0, base_lift=-2.0)
            ears(frame, back=4.0, twitch=1.0, phase=p)
        stash_action(armature_obj, action)

    # ----------------------------------------------------------------- Attack
    if "attack" in actions_lower:
        action = bpy.data.actions.new("Attack")
        ensure_animation_data(armature_obj).action = action
        # Pounce / bite: wind-up, launch, snap, settle.
        poses = (
            # frame, hips forward, hips z, pitch, head pitch, neck pitch, ears, tail lift
            (1, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 3.0),
            (5, -0.03, -0.07, 2.0, -8.0, -8.0, 12.0, 8.0),
            (9, 0.07, 0.02, -7.0, 16.0, 14.0, 16.0, 18.0),
            (12, 0.09, 0.01, -9.0, 24.0, 18.0, 16.0, 20.0),
            (16, 0.06, 0.0, -4.0, 8.0, 6.0, 8.0, 10.0),
            (20, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 3.0),
        )
        for frame, fwd, hz, pitch, head_pitch, neck_pitch, ear, tail in poses:
            set_loc(frame, "Hips", y=fwd * scale, z=hz * scale)
            set_rot(frame, "Hips", rx=pitch)
            set_rot(frame, "Spine", rx=pitch * 0.4)
            set_rot(frame, "Chest", rx=pitch * 0.3)
            set_rot(frame, "Neck", rx=neck_pitch)
            set_rot(frame, "Head", rx=head_pitch)
            # Keep the feet planted under the body while the torso pounces.
            for side in ("L", "R"):
                for front, base_swing, base_bend in ((True, 10.0, 18.0), (False, -8.0, 22.0)):
                    upper = "FrontUpper" if front else "HindUpper"
                    lower = "FrontLower" if front else "HindLower"
                    paw = "FrontPaw" if front else "HindPaw"
                    set_rot(frame, _f(upper, side), rx=-facing * base_swing)
                    set_rot(frame, _f(lower, side), rx=-facing * base_bend)
                    set_rot(frame, _f(paw, side), rx=facing * (base_bend * 0.4 + base_swing * 0.4))
            for i in (1, 2, 3):
                set_rot(frame, "Tail.%02d" % i, rx=tail * (0.5 + 0.25 * i))
            ears(frame, back=ear)
        stash_action(armature_obj, action)

    reset_pose(armature_obj)
