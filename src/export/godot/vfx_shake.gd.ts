/** Camera shake of an effect: the editor's per-tick offsets on the active camera, in step with the "play" animation. */
export const VFX_SHAKE_GD = `extends Node
## VFX Studio export: camera shake, in step with the "play" animation.
## Uses the camera's h_offset / v_offset, so your own camera code keeps full control of its position.
@export var strength := 1.0 ## 0 turns the shake off.
@export var full_within := 20.0 ## Metres from the effect with the full shake...
@export var none_beyond := 60.0 ## ...fading to none here.
@export var starts := PackedInt32Array() ## First tick of each shake.
@export var lengths := PackedInt32Array() ## Ticks of each shake.
@export var offsets := PackedVector2Array() ## Right / up offset (m) per tick, all shakes in a row.

var _applied := Vector2.ZERO
var _camera: Camera3D = null

func _ready() -> void:
	process_priority = 1 # after the AnimationPlayer: the shake would lag one frame
	process_priority = 1000

func _process(_delta: float) -> void:
	_release()
	var player := get_node_or_null("../AnimationPlayer") as AnimationPlayer
	var cam := get_viewport().get_camera_3d()
	if player == null or cam == null or not player.is_playing() or strength <= 0.0:
		return
	var at := _offset_at(player.current_animation_position * 60.0)
	if at == Vector2.ZERO:
		return
	var origin := (get_parent() as Node3D).global_position
	var near := 1.0 - smoothstep(full_within, none_beyond, cam.global_position.distance_to(origin))
	_camera = cam
	_applied = at * strength * near
	cam.h_offset += _applied.x
	cam.v_offset += _applied.y

func _exit_tree() -> void:
	_release()

func _release() -> void:
	if is_instance_valid(_camera):
		_camera.h_offset -= _applied.x
		_camera.v_offset -= _applied.y
	_camera = null
	_applied = Vector2.ZERO

func _offset_at(tick: float) -> Vector2:
	var first := 0
	for i in starts.size():
		var t := tick - starts[i]
		if t >= 0.0 and t < lengths[i] - 1:
			return offsets[first + int(t)].lerp(offsets[first + int(t) + 1], fposmod(t, 1.0))
		first += lengths[i]
	return Vector2.ZERO
`;
