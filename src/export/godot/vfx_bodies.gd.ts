// The GDScript shipped with every Godot export that has baked 3D objects (written to <package>/vfx_bodies.gd): things that
// ride a path, bend like paper or cloth, wear a picture, or are imported models. It reads bodies.json (src/export/bodies.ts:
// the shape once, a track per piece) and draws each layer as one MultiMesh in step with the scene's "play" animation. The
// bending runs in the vertex shader with the editor's own formula. A TS string so exporters write it without file access.
import { BEND_GLSL } from '../../render/meshBend.ts';
import { BODY_FRAME, type Body } from '../bodies.ts';

export type GodotBody = Omit<Body, 'order' | 'textureFile'> & { priority?: number; texture?: string };

export const bodiesJson = (layers: GodotBody[]): string => JSON.stringify({ format: 'vfx-studio-bodies', version: 1, ticksPerSecond: 60, layers });

export const VFX_BODIES_GD = `extends Node3D
## VFX Studio export: draws the effect's moving 3D objects (paper, cloth, props on paths, imported models) from baked
## tracks, in sync with the sibling AnimationPlayer's "play" animation. Data: a JSON file next to this script.

@export_file("*.json") var data_path: String
@export var player_path: NodePath = ^"../AnimationPlayer"

const FRAME := ${BODY_FRAME} # tick, position, rotation, size, colour, alpha, cell, share of the bend
# COLOR = tint x model colour (linear); INSTANCE_CUSTOM = (wave start, picture cell, share of the bend). UV from the bottom left.
const SHADER := """
shader_type spatial;
render_mode %s;
uniform sampler2D tex : source_color, filter_linear_mipmap, repeat_disable;
uniform bool use_tex = false;
uniform vec2 grid = vec2(1.0);
uniform bool repeats = false;
uniform vec2 scroll = vec2(0.0);
uniform float time_s = 0.0;
uniform float emission = 0.0;
uniform float roughness = 0.75;
uniform float metalness = 0.0;
uniform float cutoff = 0.5;
varying flat float cell;
${BEND_GLSL.trim()}
void vertex() {
	cell = INSTANCE_CUSTOM.y;
	if (uBend.x != 0.0 || uBend.w != 0.0) { vfxBend(VERTEX, NORMAL, INSTANCE_CUSTOM.x, INSTANCE_CUSTOM.z); }
}
void fragment() {
	vec3 rgb = COLOR.rgb;
	float a = COLOR.a;
	if (use_tex) {
		vec2 at = UV + scroll * time_s;
		vec2 f = clamp(repeats ? fract(at) : at, 0.002, 0.998);
		vec2 corner = vec2(mod(floor(cell + 0.5), grid.x), floor(floor(cell + 0.5) / grid.x));
		vec4 t = textureGrad(tex, (corner + vec2(f.x, 1.0 - f.y)) / grid, dFdx(at) / grid, dFdy(at) / grid);
		rgb *= t.rgb;
		a *= t.a;
	}
	#LOOK
}
"""

var _layers: Array = []

func _ready() -> void:
	process_priority = 1 # after the AnimationPlayer
	var f := FileAccess.open(data_path, FileAccess.READ)
	if f == null:
		push_warning("vfx_bodies: cannot read %s" % data_path)
		return
	var data = JSON.parse_string(f.get_as_text())
	if typeof(data) != TYPE_DICTIONARY:
		push_warning("vfx_bodies: bad data in %s" % data_path)
		return
	for layer in data.layers:
		var mm := MultiMesh.new()
		mm.transform_format = MultiMesh.TRANSFORM_3D
		mm.use_colors = true
		mm.use_custom_data = true
		mm.mesh = _mesh(layer.geometry)
		mm.instance_count = layer.pieces.size()
		mm.visible_instance_count = 0
		var node := MultiMeshInstance3D.new()
		node.multimesh = mm
		node.material_override = _material(layer)
		node.custom_aabb = AABB(Vector3.ONE * -20.0, Vector3.ONE * 40.0)
		if layer.blend != "opaque" and layer.blend != "cutout":
			node.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		add_child(node)
		_layers.append({"pieces": layer.pieces, "mm": mm, "mat": node.material_override})

func _mesh(g: Dictionary) -> ArrayMesh:
	var vertices := PackedVector3Array()
	var normals := PackedVector3Array()
	var uvs := PackedVector2Array()
	var colors := PackedColorArray()
	var p: Array = g.positions
	var n: Array = g.normals
	var tinted: bool = g.has("colors")
	for i in range(0, p.size(), 3):
		vertices.append(Vector3(p[i], p[i + 1], p[i + 2]))
		normals.append(Vector3(n[i], n[i + 1], n[i + 2]))
		uvs.append(Vector2(g.uvs[i / 3 * 2], g.uvs[i / 3 * 2 + 1]))
		colors.append(Color(g.colors[i], g.colors[i + 1], g.colors[i + 2]) if tinted else Color.WHITE)
	var indices := PackedInt32Array()
	for i in range(0, g.indices.size(), 3): # Godot's front faces run clockwise
		indices.append_array(PackedInt32Array([int(g.indices[i]), int(g.indices[i + 2]), int(g.indices[i + 1])]))
	var arrays := []
	arrays.resize(Mesh.ARRAY_MAX)
	arrays[Mesh.ARRAY_VERTEX] = vertices
	arrays[Mesh.ARRAY_NORMAL] = normals
	arrays[Mesh.ARRAY_TEX_UV] = uvs
	arrays[Mesh.ARRAY_COLOR] = colors
	arrays[Mesh.ARRAY_INDEX] = indices
	var mesh := ArrayMesh.new()
	mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arrays)
	return mesh

func _material(layer: Dictionary) -> ShaderMaterial:
	var lit: bool = layer.lit
	var modes := ["cull_disabled" if layer.twoSided else "cull_back"]
	var look := "ALBEDO = rgb; ROUGHNESS = roughness; METALLIC = metalness; EMISSION = rgb * emission;"
	if not lit:
		modes.append("unshaded")
		look = "ALBEDO = rgb * (1.0 + emission);"
	match layer.blend:
		"additive":
			modes.append_array(["blend_add", "depth_draw_never"])
			look += " ALPHA = a;"
		"translucent":
			modes.append("depth_draw_always")
			look += " ALPHA = a;"
		"cutout":
			look += " if (a < cutoff) { discard; }"
	var sh := Shader.new()
	sh.code = (SHADER % ", ".join(modes)).replace("#LOOK", look)
	var mat := ShaderMaterial.new()
	mat.shader = sh
	mat.render_priority = int(layer.get("priority", 0))
	for key in ["emission", "roughness", "metalness", "cutoff"]:
		mat.set_shader_parameter(key, float(layer[key]))
	if layer.has("texture"):
		mat.set_shader_parameter("tex", load(layer.texture))
		mat.set_shader_parameter("use_tex", true)
		mat.set_shader_parameter("grid", Vector2(layer.grid[0], layer.grid[1]))
		mat.set_shader_parameter("repeats", bool(layer.repeats))
		if layer.has("scroll"):
			mat.set_shader_parameter("scroll", Vector2(layer.scroll[0], layer.scroll[1]))
	if layer.has("bend"):
		var b: Dictionary = layer.bend
		mat.set_shader_parameter("uBend", Vector4(b.flutter, b.speed, b.waves, b.curl))
		mat.set_shader_parameter("uBendShape", Vector4(b.angle, b.softness, 1.0 if b.hold == "front" else 0.0, layer.aspect))
	return mat

func _process(_delta: float) -> void:
	var player := get_node_or_null(player_path) as AnimationPlayer
	var tick := -1.0
	if player != null and player.is_playing():
		tick = player.current_animation_position * 60.0
	for layer in _layers:
		var mm: MultiMesh = layer.mm
		var shown := 0
		if tick >= 0.0:
			layer.mat.set_shader_parameter("time_s", tick / 60.0)
			layer.mat.set_shader_parameter("uBendTime", tick / 60.0)
			for piece in layer.pieces:
				if tick >= float(piece.start) and tick < float(piece.end):
					_place(mm, shown, piece, tick)
					shown += 1
		mm.visible_instance_count = shown

func _place(mm: MultiMesh, slot: int, piece: Dictionary, tick: float) -> void:
	var f: Array = piece.frames
	var last := f.size() - FRAME
	var a := 0
	while a + FRAME < last and float(f[a + FRAME]) <= tick:
		a += FRAME
	var b := mini(a + FRAME, last)
	var u := clampf((tick - f[a]) / maxf(0.001, f[b] - f[a]), 0.0, 1.0)
	var at := Vector3(f[a + 1], f[a + 2], f[a + 3]).lerp(Vector3(f[b + 1], f[b + 2], f[b + 3]), u)
	var turn := Quaternion(f[a + 4], f[a + 5], f[a + 6], f[a + 7]).normalized().slerp(Quaternion(f[b + 4], f[b + 5], f[b + 6], f[b + 7]).normalized(), u)
	var size: float = maxf(0.0001, lerpf(f[a + 8], f[b + 8], u))
	mm.set_instance_transform(slot, Transform3D(Basis(turn).scaled(Vector3.ONE * size), at))
	var tint := Color(f[a + 9], f[a + 10], f[a + 11], f[a + 12]).lerp(Color(f[b + 9], f[b + 10], f[b + 11], f[b + 12]), u)
	mm.set_instance_color(slot, tint.srgb_to_linear())
	mm.set_instance_custom_data(slot, Color(piece.phase, f[a + 13], lerpf(f[a + 14], f[b + 14], u), 0.0))
`;
