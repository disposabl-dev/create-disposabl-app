---
name: disposabl-game-studio
description: Native GPU Game Studio — builds console-grade 2.5D side-scrolling platformers and 3D GPU worlds on Exact's native engine (Metal/Vulkan/WebGPU) with Rapier 3D physics, genre-matched cameras, 5-channel PBR assets, CustomMaterial WGSL slope/shoreline terrain splatting, sculpted foliage/architecture, real checkpoint saves, full-screen split touch, and 8 Rust invariants.
---

# Disposabl Game Studio — Genre-Matched 2.5D/3D Craft, Rapier Physics & Next-Gen PBR

Every game uses Exact's native GPU engine (`exact-game` + `exact-game-physics`) compiling to Metal, Vulkan, and WebGPU. Never build a game as an SVG/DOM or Canvas 2D web app, and never name the engine, physics library, renderer, or graphics API in player-facing text (title screens, menus, OG cards, store listings, or launch posts).

## 1. Mandatory Manifest, Orientation & Full-Bleed Edge-to-Edge Setup

- **`apps/apps/app.json`:**
  ```json
  {
    "display": "fullscreen",
    "orientation": "landscape",
    "game": {
      "assets": true,
      "audio": true,
      "render": {
        "crate": "my-game-render",
        "hooks": "MyHooks",
        "shaders": "shaders::SHADERS",
        "workers": false
      }
    }
  }
  ```
  Use `"orientation": "landscape"` for side-scrollers, platformers, racers, shooters, and strategy games; `"portrait"` only for vertical-first genres.
- **`apps/apps/logic/Cargo.toml`:** `workspace = "../.shells"`, depending on `exact-game`, `exact-game-physics.workspace = true`, and `serde`. (`logic/` must never depend on the `render/` crate.)
- **Full-bleed canvas & quiet HUD (`apps/apps/app.contract`):**
  - Set `viewport-fit="cover"` on the root (and `-exact-safe-area="none"` on the game route and canvas) with `<canvas surface=world(...) position="absolute" inset=0 width="100%" height="100%">` so the world fills 100% of every screen edge-to-edge.
  - Apply safe-area insets (`var(--exact-safe-area-inset-*)` + unfolded foldable top-right system-bar clearance strictly on wide foldables, never pushing desktop HUD off-edge) to interactive HUD controls only. Set `pointer-events="none"` on every non-interactive HUD wrapper.
  - **Title, HUD & Profile:** Title screen shows the game title over the live world + `Play` (+ `Continue` **only** when a real saved checkpoint exists), with Profile/Settings (`Light / Dark / System`, Accent, Legal, Sign Out, Delete Account) reachable cleanly top-right on title and pause (outside active play; closing Profile resumes at the exact position without leaking the dismissal tap into gameplay). In-game HUD has `≤ 3` elements and `≤ 6` words. Pause menu has `≤ 5` items.

## 2. Genre-Matched Camera Law (Crisp 2.5D Side-Scroller Default for Platformers)

Never assume 3D GPU rendering dictates a behind-the-player chase camera. Match the camera to the genre's iconic feel:

1. **Classic Side-Scrolling Platformers → 2.5D Side-Scrolling Camera (Default):**
   - Lock player movement, pipes, brick/question blocks, coin arcs, enemies, and boss fights cleanly to the `Z = 0` gameplay plane (`+X` forward, `+Y` vertical jump) while rendering full 3D PBR meshes, real shadows, water, caustics, and multi-layered depth parallax.
   - Frame with a side-on perspective camera along `+Z` and a gentle telephoto FOV (`fov_y_degrees: 34.0..38.0`) so every takeoff, jump arc, ledge, and stomp reads with 100% spatial certainty and zero arch/corridor occlusion:
     ```rust
     w.spawn_named("camera", (
         Transform::at(start_x + 2.4, start_y + 2.6, 15.5)
             .looking_at(Vec3::new(start_x + 2.4, start_y + 1.1, 0.0), Vec3::Y),
         Camera { projection: Projection::Perspective, fov_y_degrees: 36.0, near: 0.2, far: 400.0, ..Camera::default() },
     ));
     ```
     Update smoothly in `tick` with directional lookahead (`+2.2` facing right, `-1.4` facing left), vertical deadzone, and soft arena framing at boss fights.
   - **4-Layer Z-Parallax Staging:**
     - **Foreground (`Z = +3.0..+5.0`):** Low silhouette foliage/pilings strictly below footline or at screen margins — never crossing the sightline between `camera` and `player`.
     - **Playable stage (`Z = -1.2..+1.2`):** Crisp readable platforms, beveled pipes, interactive brick & question blocks (spring bump + coin pop + sparks), coin parabolas tracing real jump arcs, spring pads, moving platforms, checkpoint flagpoles, and boss arena.
     - **Mid-ground storytelling (`Z = -3.5..-14.0`):** Sunlit arches, stone ruins, windmills, waterfalls, docks, and cliffs casting real shadows.
     - **Far vistas (`Z = -20.0..-90.0`):** Layered mountain silhouettes, distant islands, towers, and soft clouds blended by height fog.
2. **Open-World 3D Exploration / Racing / Third-Person Arena:** Use a trailing `Follow` or `Orbit` camera only when the prompt explicitly calls for open 3D exploration or racing, and enforce Invariant #7 (zero camera sightline occlusion).

## 3. Mandatory Rapier 3D Physics (`exact-game-physics`)

All collisions, ground detection, slopes, moving platforms, and combat use `exact-game-physics`:
- Static world geometry uses `Collider::of(&mesh)` or `Shape::heightfield(...)` with `SOLID_MASK`.
- Player locomotion uses `CapsuleController` with snap-to-ground, step-climb, coyote time (`0.11s`), jump buffering (`0.12s`), variable jump cut, and tactile squash/stretch + hit-stop in `Game::present`.
- Enemy separation cleanly distinguishes aerial stomps (`vy < 0` and feet above enemy waist) from ground/side contact damage (`ENEMY_MASK`), with knockback and invulnerability frames.
- Follow `logic/` determinism lints: `exact_game::math::*`, `w.rand`/`w.rng`, and deterministic entity iteration.

## 4. Next-Gen 3D PBR Visuals: Sculpted Art, WGSL Splatting, HDR IBL & Juice

Ban primitive blockout art: **never ship stacked 3-sphere/cone trees, single-color plastic-green heightfields, toothpick cylinder grass, unmotivated test-wall cinderblocks, or floating unanchored landmarks.**

### A. Asset, Sculpting & Material Rules (Compiler-Verified Engine Traps)
1. **Sculpted silhouettes & grounded landmarks:** Author baked `art/*.glb` models or multi-mesh, multi-material, UV-mapped, vertex-colored `World::generated_model("name.model", Model { .. })` with beveled edges:
   - **Foliage:** Tapered curved trunks with root flares seated into terrain + clustered layered organic canopies — never 3 stacked spheres on a cylinder.
   - **Architecture & Props:** Beveled pipes with dark interiors, chamfered brick/question blocks with rivets/glyphs, stone bridges with columns/pilings seated into ground, and grounded stone plinths under every beacon/checkpoint (`Invariant #8`).
2. **5-Channel PBR textures (unique flat PNG stems across folders; declare standalone `.tex` in `Game::ASSETS`):**
   - `art/textures/<mat>_albedo.png` → sRGB albedo (`"<mat>_albedo.tex"`)
   - `art/textures/<mat>_emissive.png` → sRGB glow (`"<mat>_emissive.tex"`)
   - `art/data/<mat>_normal.png` → linear tangent-space normal (`"<mat>_normal.tex"`)
   - `art/data/<mat>_mr.png` → linear packed **G = roughness, B = metallic, A = clearcoat mask** (`"<mat>_mr.tex"`, `clearcoat_mask_from_alpha: true`)
   - `art/data/<mat>_ao.png` → linear ambient occlusion (`"<mat>_ao.tex"`)
   - `art/data/rgbm/sky_ibl.png` → linear HDR equirectangular IBL skybox (`"sky_ibl.tex"`)
3. **Avoid glossy chrome spheres:** `MaterialData::default()` sets `metallic: 1.0, roughness: 1.0`. On any matte material without a `metallic_roughness_texture`, **explicitly set `metallic: 0.0`**. Remember `Material::rgb` and light RGB arrays are **linear** (use `Material::hex` or `Material::srgb` for sRGB colors).
4. **Slope-Based Terrain Splatting & Shoreline Foam (`CustomMaterial` WGSL):** Pair `forward` + `shadow` pipelines (`exact-game-render:material` + `exact-game-render:material_shadows` preludes) to blend sunlit turf on flat tops (`smoothstep(0.66, 0.84, world_n.y)`), triplanar stratified cliff rock on steep faces, warm wet sand near water, and animated shoreline foam where `abs(world_pos.y - water_y) < 0.24`, plus a second `CustomMaterial` for wind-swaying hero foliage. *(Keep `MeshOutline` on characters/enemies/pickups — it is refused on `CustomMaterial` and `AlphaMode::Mask`/`Blend`.)*
5. **Expressive Grounded Animation & Winding:** Build chunky stylized rigs via `Rig::new().sides(12)...` (or baked `.glb`), attach hats/scarves via `SocketFollow`, add 2-bone `Ik` foot grounding, verify outward **CCW winding** (`(b - a).cross(c - a).dot(n) > 0`) before `MeshOutline`, and drive squash/stretch, dust puffs (`WorldSpace` `Emitter`), and hit flashes in `Game::present`.

### B. Console Lighting, Water, Volumetric Shafts & Particles
```rust
w.insert_resource(Environment {
    exposure: 1.05, tone_mapping: ToneMapping::Aces,
    fog: Some(Fog::new(0.011, 0.08)),
    bloom: Some(Bloom { threshold: 1.0, intensity: 0.14, radius: 1.5 }),
    ..Default::default()
});
w.insert_resource(EnvironmentMap {
    texture: "sky_ibl.tex".into(), intensity: 1.15,
    rgbm: 8.0, // f32 HDR range multiplier (0.0 = non-RGBM), NOT bool
    visible: true, rotation: 0.0,
});
w.insert_resource(Shadows {
    resolution: 2048, distance: 65.0, cascades: 3, softness: 1.5,
    filter: ShadowFilter::ReceiverPlane, cache_static: true, ..Default::default()
});
w.insert_resource(AmbientOcclusion { radius: 0.65, intensity: 0.9, quality: AoQuality::High });
w.insert_resource(Water {
    height: -0.4, color: [0.02, 0.14, 0.18], clarity: 0.88,
    waves: Waves { amplitude: 0.03, wavelength: 2.4, speed: 0.7 },
    caustics: Some(Caustics { strength: 0.45, scale: 1.6 }),
    shafts: Some(Shafts { intensity: 0.65, length: 0.55 }),
});
```

## 5. Full-Screen Split Touch Input, Real Checkpoints & Honest Commerce

```rust
fn actions() -> Actions {
    Actions::new()
        .stick("move", Stick::wasd().or_arrows().or_pad(Pad::Left).or_touch(Region::Left))
        .button("jump", &["Space", "GamepadSouth"])
        .button_touch("jump", Region::Right)
        .hold("dash", &["ShiftLeft", "GamepadEast"], 0.2)
}
```
- `Region::Left` anchors a floating 60pt stick at finger-down anywhere on the left half; `Region::Right` registers jumps anywhere on the right half (compute any custom touch split dynamically from `input.viewport().x * 0.5`, never a hardcoded pixel constant!).
- Switch HUD hints live from `exactViewport().pointer` (`"coarse"` vs `"fine"`) and `getGamepads()`; dismiss each hint only after the player completes that action. Stay silent until first user gesture.
- **Real Checkpoint Persistence & `Continue`:** Register dynamic sim state in `Game::register` so `Sim::save()` / `Sim::restore(&slot)` round-trips cleanly. Crossing a mid-level checkpoint flagpole persists the save bytes; `Continue` appears only with a valid save and restores that exact checkpoint/coins/state (never restarting fresh `Play`).
- **Honest pass & sharing:** Follow `disposabl-pricing-monetization` §4 (`@exact/purchases`; empty restore leaves content locked) and immutable `shares` links opening cleanly in a fresh browser.

## 6. Eight Mandatory Physics, Sightline & Structural Invariants (`logic/tests/physics_invariants.rs`)

Run `./exact.mjs test-rust` and pass all **8** invariants before visual review:
1. **Sustained Wall-Stop:** Running into a solid obstacle for 120+ ticks never penetrates.
2. **Ground & Slope Support:** Standing on ground, ledges, and slopes stays stably grounded.
3. **Jump Arc & Overhead Ceiling:** Jump clears designed heights, cancels upward velocity on ceiling contact, and triggers interactive brick/question blocks.
4. **Enemy Ground Contact Damage:** Walking into an enemy deals damage + knockback.
5. **Aerial Stomp Resolution:** Descending onto an enemy defeats/damages it and grants bounce without hurting the player.
6. **Zero Collectible / Prop Overlap:** Every spawned coin, relic, checkpoint, and enemy spawn has empty `physics::overlap(..., SOLID_MASK)`.
7. **Unobstructed Camera Sightline:** At spawn, checkpoints, jump apexes, and foreground obstructions along the full path, `physics::raycast` from `camera` to `player` against `SOLID_MASK` returns `None` (zero arch/ferry/scenery occlusion).
8. **Grounded Landmarks, Boss-Gated Goal & Real Checkpoint `Continue`:** Every static landmark/tree/beacon casts downward into solid ground (zero floating slabs); touching the exit while `boss.alive == true` leaves `level_cleared == false`, and defeating the boss unlocks completion; saving at a checkpoint and restoring in a fresh `Sim` resumes at the checkpoint position with preserved progress.

Verify live in browser automation under both `prefer pointer fine` and `prefer pointer coarse` (mid-left drag + mid-right tap away from corners, zero keyboard strings, silent start).
