# Old tool names

Editmamei 2.0 has one set of tools for every editor. The 1.x names that start with `ps_` or
`gimp_` are gone, except the few kept at the end of this page. A call to an old name is refused,
and the error names the tool that replaced it. When the call converts exactly, the error also
gives the same call in the new form.

Use this page to update saved prompts, skills and scripts. To list the old names your own files
still use, run `editmamei migrate --scan <file or folder>`. Step lists in `run_steps` and
saved looks still accept old names.

Generated from the tool tables in `src/verbs/`. A test keeps the two identical.

## What changed in every call

- A tool that works on a document takes `document`, an id tagged with its editor, such as
  `"ps:1234"` or `"gimp:3"`. `open_photo` and `inspect` return these ids. GIMP's `image`
  field is now `document`.
- Each call names its document and its layer. Nothing switches the active document or the
  selected layer first.
- `tool_guide tool=<name>` shows a tool's fields, and `tool_guide` alone lists every tool.

## Tools

The 2.0 tool for each old name. Where the old tool was one fixed job, the 2.0 call shows the
option that does it.

| Old name | 2.0 call |
| --- | --- |
| `gimp_add_adjustment` | `add_adjustment` |
| `gimp_add_effect` | `add_effect` |
| `gimp_bake` | `bake op=in_place` |
| `gimp_batch` | `batch` |
| `gimp_canvas` | `canvas_size` |
| `gimp_checkpoint` | `history` |
| `gimp_close_document` | `close_photo` |
| `gimp_compare` | `compare` |
| `gimp_convert_image_mode` | `convert_mode` |
| `gimp_create_document` | `new_canvas` |
| `gimp_crop_document` | `crop` |
| `gimp_cut_out` | `place_image` |
| `gimp_edit_photo_set` | `edit_set editor=gimp` |
| `gimp_export` | `export_photo` |
| `gimp_fill` | `fill` |
| `gimp_filter` | `manage_filters` |
| `gimp_get_histogram` | `get_histogram` |
| `gimp_get_preview` | `preview` |
| `gimp_get_selection_preview` | `selection_preview` |
| `gimp_inspect` | `inspect` |
| `gimp_layer` | `layer` |
| `gimp_layer_mask` | `layer_mask` |
| `gimp_match_layer` | `match_layer` |
| `gimp_modify_selection` | `modify_selection` |
| `gimp_my_mindset` | `my_mindset` |
| `gimp_open_document` | `open_photo` |
| `gimp_overview` | `status` |
| `gimp_ping` | `status` |
| `gimp_place_image` | `place_image` |
| `gimp_plan_edit` | `plan_edit op=plan` |
| `gimp_resize_image` | `resize` |
| `gimp_save_xcf` | `export_photo` |
| `gimp_select` | `select` |
| `gimp_select_object` | `select` |
| `gimp_text` | `text` |
| `gimp_transform_canvas` | `transform_image` |
| `gimp_transform_layer` | `transform_layer` |
| `ps_add_adjustment_layer` | `add_adjustment` |
| `ps_add_fill_layer` | `fill` |
| `ps_add_layer_style` | `layer_style` |
| `ps_add_text_to_object` | `text` |
| `ps_apply_adjustment` | `add_effect` |
| `ps_apply_camera_raw` | `develop` |
| `ps_apply_image` | `apply_image` |
| `ps_bake_layer` | `bake op=new_layer` |
| `ps_batch` | `batch` |
| `ps_calculations` | `apply_image` |
| `ps_clipping_mask` | `layer` |
| `ps_close_document` | `close_photo` |
| `ps_compare_regions` | `compare` |
| `ps_convert_image_mode` | `convert_mode` |
| `ps_convert_to_smart_object` | `smart_object op=convert` |
| `ps_copy_to_new_layer` | `layer` |
| `ps_create_document` | `new_canvas` |
| `ps_create_layer` | `layer op=create` |
| `ps_crop_document` | `crop` |
| `ps_delete_layer` | `layer op=delete` |
| `ps_detect` | `find_objects` |
| `ps_detect_landmarks` | `find_objects` |
| `ps_develop_raw` | `develop` |
| `ps_document` | `inspect` |
| `ps_duplicate_layer` | `layer op=duplicate` |
| `ps_edit_object` | `retouch` |
| `ps_edit_photo_set` | `edit_set editor=photoshop` |
| `ps_execute_script` | `execute_script` |
| `ps_export` | `export_photo` |
| `ps_fill_layer` | `fill` |
| `ps_filter` | `add_effect` |
| `ps_generative_remove` | `retouch` |
| `ps_get_histogram` | `get_histogram` |
| `ps_get_layer_bounds_diff` | `compare` |
| `ps_get_preview` | `preview` |
| `ps_get_selection_preview` | `selection_preview` |
| `ps_group` | `layer` |
| `ps_guides` | `guides` |
| `ps_inspect` | `inspect` |
| `ps_layer_mask` | `layer_mask` |
| `ps_list_actions` | `actions op=list` |
| `ps_list_capabilities` | `status` |
| `ps_merge` | `layer` |
| `ps_modify_selection` | `modify_selection` |
| `ps_move_layer_to_position` | `layer` |
| `ps_my_mindset` | `my_mindset` |
| `ps_open_document` | `open_photo` |
| `ps_overview` | `status` |
| `ps_path` | `path` |
| `ps_ping` | `status` |
| `ps_place_image` | `place_image` |
| `ps_plan_edit` | `plan_edit op=plan` |
| `ps_play_action` | `actions` |
| `ps_rasterize_layer` | `layer` |
| `ps_read_scene` | `read_scene` |
| `ps_redo` | `history` |
| `ps_relight` | `relight` |
| `ps_replace_sky` | `replace_sky op=replace` |
| `ps_report_problem` | `report_problem` |
| `ps_resize_image` | `resize` |
| `ps_resolve_placement` | `find_objects` |
| `ps_retouch` | `retouch` |
| `ps_save_psd` | `export_photo` |
| `ps_select` | `select` |
| `ps_select_by_reference` | `select` |
| `ps_select_face_feature` | `select` |
| `ps_select_layer` | `layer` |
| `ps_select_object` | `select` |
| `ps_select_sky` | `select mode=sky` |
| `ps_select_subject` | `select mode=subject` |
| `ps_select_subject_instance` | `select mode=named_object label=person` |
| `ps_selection_channel` | `saved_selection` |
| `ps_sequence` | `run_steps` |
| `ps_set_layer` | `layer` |
| `ps_shape` | `shape` |
| `ps_text` | `text` |
| `ps_transform_canvas` | `transform_image` |
| `ps_transform_layer` | `transform_layer` |
| `ps_undo` | `history` |
| `ps_vector_mask` | `layer_mask` |
| `ps_warp_layer` | `warp_layer` |
| `ps_warp_layer_along` | `warp_layer` |
| `ps_warp_layer_mesh` | `warp_layer` |
| `ps_warp_layer_region` | `warp_layer` |
| `ps_warp_layer_to` | `warp_layer` |

## Ops, modes and types that moved

An op, mode or type keeps its name in the 2.0 tool unless it is listed here. The field that holds
it may have a new name: `tool_guide` shows it.

| Old call | 2.0 call |
| --- | --- |
| `gimp_add_adjustment type=gaussian_blur` | `add_effect type=gaussian_blur` |
| `gimp_add_adjustment type=noise_reduction` | `add_effect type=noise_reduction` |
| `gimp_add_adjustment type=shadows_highlights` | `add_effect type=shadows_highlights` |
| `gimp_add_adjustment type=sharpen` | `add_effect type=sharpen` |
| `gimp_add_effect type=black_white` | `add_adjustment type=channel_mixer` |
| `gimp_add_effect type=drop_shadow` | `layer_style op=add` |
| `gimp_add_effect type=outer_glow` | `layer_style op=add` |
| `gimp_add_effect type=outline` | `layer_style op=add` |
| `gimp_checkpoint op=create` | `history op=checkpoint` |
| `gimp_checkpoint op=list` | `inspect what=history` |
| `gimp_cut_out op=copy` | `place_image op=cut_out` |
| `gimp_cut_out op=measure` | `place_image op=cut_out` |
| `gimp_cut_out op=place` | `place_image op=cut_out` |
| `gimp_fill op=linear_gradient` | `fill op=gradient_layer` |
| `gimp_fill op=paint` | `fill op=color` |
| `gimp_fill op=radial_gradient` | `fill op=gradient_layer` |
| `gimp_fill op=solid` | `fill op=color_layer` |
| `gimp_filter op=delete` | `manage_filters op=remove` |
| `gimp_filter op=set_visibility` | `manage_filters op=show` |
| `gimp_inspect what=channels` | `saved_selection op=list` |
| `gimp_inspect what=filter` | `manage_filters op=list` |
| `gimp_layer op=create_group` | `layer op=group` |
| `gimp_modify_selection op=delete` | `saved_selection op=delete` |
| `gimp_modify_selection op=invert` | `select mode=invert` |
| `gimp_select mode=alpha` | `select mode=layer_pixels` |
| `gimp_select mode=channel` | `saved_selection op=load` |
| `gimp_select mode=gradient_linear` | `layer_mask op=gradient` |
| `gimp_select mode=gradient_radial` | `layer_mask op=gradient` |
| `gimp_text op=set_alignment` | `text op=set` |
| `gimp_text op=set_box` | `text op=set` |
| `gimp_text op=set_color` | `text op=set` |
| `gimp_text op=set_content` | `text op=set` |
| `gimp_text op=set_font` | `text op=set` |
| `ps_add_adjustment_layer type=clarity_dehaze` | `add_adjustment type=clarity` |
| `ps_add_adjustment_layer type=grain` | `add_effect type=grain` |
| `ps_add_fill_layer fill_type=gradient` | `fill op=gradient_layer` |
| `ps_add_fill_layer fill_type=solid_color` | `fill op=color_layer` |
| `ps_add_layer_style style=color_overlay` | `layer_style op=add` |
| `ps_add_layer_style style=drop_shadow` | `layer_style op=add` |
| `ps_add_layer_style style=inner_glow` | `layer_style op=add` |
| `ps_add_layer_style style=inner_shadow` | `layer_style op=add` |
| `ps_add_layer_style style=outer_glow` | `layer_style op=add` |
| `ps_add_layer_style style=stroke` | `layer_style op=add` |
| `ps_apply_camera_raw mode=adjust_existing` | `develop op=adjust_layer` |
| `ps_apply_camera_raw mode=apply` | `develop op=adjust_layer` |
| `ps_apply_camera_raw mode=read` | `develop op=read_layer` |
| `ps_clipping_mask op=create` | `layer op=set` |
| `ps_clipping_mask op=release` | `layer op=set` |
| `ps_convert_to_smart_object mode=new_via_copy` | `smart_object op=copy` |
| `ps_develop_raw mode=adjust` | `develop op=adjust_file` |
| `ps_develop_raw mode=apply` | `develop op=adjust_file` |
| `ps_develop_raw mode=read` | `develop op=read_file` |
| `ps_document op=list` | `inspect what=documents` |
| `ps_filter type=blur` | `add_effect type=surface_blur` |
| `ps_filter type=denoise` | `add_effect type=median` |
| `ps_filter type=noise` | `add_effect type=add_noise` |
| `ps_filter type=other` | `add_effect type=maximum` |
| `ps_filter type=reduce_noise` | `add_effect type=noise_reduction` |
| `ps_group op=add_layer` | `layer op=reorder` |
| `ps_group op=create` | `layer op=group` |
| `ps_group op=set_blend_mode` | `layer op=set` |
| `ps_inspect what=layer_tree` | `inspect what=layers` |
| `ps_inspect what=selection_info` | `inspect what=selection` |
| `ps_merge mode=down` | `layer op=merge_down` |
| `ps_merge mode=stamp` | `layer op=stamp_visible` |
| `ps_merge mode=visible` | `layer op=merge_visible` |
| `ps_path op=create_from_selection` | `path op=from_selection` |
| `ps_path op=load_as_selection` | `path op=to_selection` |
| `ps_path op=set_clipping` | `path op=clip` |
| `ps_retouch method=content_aware_fill` | `retouch op=fill` |
| `ps_retouch method=content_aware_move` | `retouch op=move` |
| `ps_select mode=grow` | `modify_selection op=grow` |
| `ps_select mode=inverse` | `select mode=invert` |
| `ps_select mode=similar` | `modify_selection op=similar` |
| `ps_set_layer property=blend_mode` | `layer op=set` |
| `ps_set_layer property=locked` | `layer op=set` |
| `ps_set_layer property=name` | `layer op=set` |
| `ps_set_layer property=opacity` | `layer op=set` |
| `ps_set_layer property=visibility` | `layer op=set` |
| `ps_text op=set_alignment` | `text op=set` |
| `ps_text op=set_color` | `text op=set` |
| `ps_text op=set_content` | `text op=set` |
| `ps_text op=set_font` | `text op=set` |
| `ps_vector_mask op=add` | `layer_mask op=create` |
| `ps_vector_mask op=disable` | `layer_mask op=set` |
| `ps_vector_mask op=enable` | `layer_mask op=set` |
| `ps_vector_mask op=link` | `layer_mask op=set` |
| `ps_vector_mask op=unlink` | `layer_mask op=set` |

## Fields that moved

A field keeps its name in the 2.0 tool unless it is listed here or below.

| Old field | 2.0 field | How |
| --- | --- | --- |
| `gimp_add_adjustment amount` | `add_effect amount` | sharpen; a multiplier becomes percent. |
| `gimp_add_adjustment black_level` | `add_adjustment offset` | exposure only: offset is minus the black level times two to the power of the exposure. |
| `gimp_add_adjustment compress` | `add_effect shadow_width` | compress is 100 minus the width. |
| `gimp_add_adjustment filter_id` | `add_adjustment edit` |  |
| `gimp_add_adjustment highlights` | `add_effect highlights` |  |
| `gimp_add_adjustment highlights_ccorrect` | `add_effect highlight_color_correction` |  |
| `gimp_add_adjustment mask` | `add_adjustment mask_from_selection` | The verb masks with the current selection: select first. |
| `gimp_add_adjustment radius` | `add_effect radius_px` |  |
| `gimp_add_adjustment shadows` | `add_effect shadows` |  |
| `gimp_add_adjustment shadows_ccorrect` | `add_effect color_correction` |  |
| `gimp_add_adjustment strength` | `add_effect strength` |  |
| `gimp_add_adjustment threshold` | `add_effect threshold` | GIMP sharpen moved to add_effect type=sharpen. |
| `gimp_add_adjustment whitepoint` | `add_effect white_point_shift` |  |
| `gimp_add_effect alpha` | `add_effect alpha_noise` |  |
| `gimp_add_effect blue_weight` | `add_adjustment gray` |  |
| `gimp_add_effect center_x` | `add_effect center_percent` |  |
| `gimp_add_effect center_y` | `add_effect center_percent` |  |
| `gimp_add_effect color` | `layer_style color` | For stroke and outer_glow; a shadow stays black in GIMP. |
| `gimp_add_effect edge_preservation` | `add_effect threshold` |  |
| `gimp_add_effect filter_id` | `add_effect edit` |  |
| `gimp_add_effect gamma` | `add_effect midpoint` |  |
| `gimp_add_effect green_weight` | `add_adjustment gray` |  |
| `gimp_add_effect highlight_factor` | `add_effect specular_brightness` |  |
| `gimp_add_effect mask` | `add_adjustment mask_from_selection` | The verb masks with the current selection: select first. |
| `gimp_add_effect offset_x` | `layer_style distance_px` | The shadow’s offset is a distance and the angle the light comes from (90 is above, so it falls below): distance_px and angle_degrees. |
| `gimp_add_effect offset_y` | `layer_style angle_degrees` | The shadow’s offset is a distance and the angle the light comes from (90 is above, so it falls below): distance_px and angle_degrees. |
| `gimp_add_effect preserve_luminosity` | `add_adjustment preserve_luminosity` |  |
| `gimp_add_effect red_weight` | `add_adjustment gray` | channel_mixer monochrome: percent. |
| `gimp_add_effect softness` | `add_effect feather` |  |
| `gimp_add_effect spread` | `layer_style spread_percent` | The glow’s spread is a percent of its size_px, not pixels. |
| `gimp_add_effect strength` | `add_effect amount` |  |
| `gimp_add_effect width` | `layer_style size_px` | The stroke’s width, in pixels, for style stroke. |
| `gimp_canvas offset_x` | `canvas_size offset` | offset is [x, y]: the image’s top-left corner in the new canvas, not with anchor. |
| `gimp_canvas offset_y` | `canvas_size offset` | offset is [x, y]: the image’s top-left corner in the new canvas, not with anchor. |
| `gimp_compare region_a` | `compare a` | The same rectangle, as {x, y, width, height}. |
| `gimp_compare region_b` | `compare b` | The same rectangle, as {x, y, width, height}. |
| `gimp_create_document precision` | `new_canvas bit_depth` | precision "16" and "32" are bit_depth 16 and 32; left out it is 8. |
| `gimp_cut_out channel` | `place_image label` | op=cut_out selects the thing itself, by label or inside region. |
| `gimp_cut_out from_image` | `place_image from_document` | op=cut_out: the photo the thing comes from. |
| `gimp_cut_out keep` | `place_image region` | op=cut_out: a box around the thing; how much of the photo comes along is worked out. |
| `gimp_cut_out parent_group` | `place_image group` | The group is named, not given by layer id; the layer lands at its top. |
| `gimp_cut_out to` | `place_image at` | op=cut_out: at, with width_px or height_px, for the visible thing. |
| `gimp_fill mask` | `fill mask_from_selection` | The selection is the mask, not a channel named by the call: saved_selection load the one you want first. invert_mask masks the rest. |
| `gimp_filter visible` | `manage_filters op` | show or hide. |
| `gimp_get_histogram exact` | `get_histogram region` | Built in: the verb always reads at full resolution, region included, as exact true did. |
| `gimp_get_histogram mask` | `get_histogram selected_only` | It measures the current selection, not a channel named by the call: saved_selection load the one you want first. |
| `gimp_get_selection_preview channel` | `selection_preview name` | The saved selection to show, by name. |
| `gimp_get_selection_preview style` | `selection_preview view` | overlay and mask are the same two views, now alike in every editor: overlay washes the selected area red (GIMP’s own washed the rest) and mask is black where selected. |
| `gimp_inspect filter_id` | `manage_filters filter_id` | op list. |
| `gimp_layer_mask channel` | `saved_selection name` | saved_selection op=load makes it the selection; layer_mask create source selection masks from it. |
| `gimp_layer parent_group` | `layer relative_to` | reorder with position inside: relative_to names the group. |
| `gimp_layer to_top_level` | `layer position` | reorder position top: out of any group, to the top of the document. The top of its own group is position inside, relative_to that group. |
| `gimp_modify_selection output` | `modify_selection save_as` | The result goes to a saved selection, named, and the current selection stays as it was. |
| `gimp_open_document precision` | `open_photo bit_depth` | precision "16" and "32" are bit_depth 16 and 32; "keep" is leaving it out. |
| `gimp_place_image parent_group` | `place_image group` | The group is named, not given by layer id; the layer lands at its top. |
| `gimp_place_image position` | `layer position` | place_image puts the layer at the top (index 0). For another index, place it, then layer op=reorder. |
| `gimp_select_object name` | `saved_selection name` | select mode=object or named_object makes the selection; saved_selection op=save keeps it under a name. |
| `gimp_select_object sky` | `select mode` | select mode=sky. |
| `gimp_select_object subject` | `select mode` | select mode=subject. |
| `gimp_select cx` | `layer_mask center` | radial gradient: fully shown here. |
| `gimp_select cy` | `layer_mask center` | radial gradient: fully shown here. |
| `gimp_select name` | `saved_selection name` | select makes the selection; saved_selection op=save keeps it under a name. |
| `gimp_select radius` | `layer_mask radius_px` | radial gradient: fully hidden at this distance. |
| `gimp_select sample_merged` | `select sample_all_layers` | magic_wand: the same switch. |
| `gimp_select source` | `saved_selection name` | mode channel copied a saved selection: saved_selection op=load. |
| `gimp_select threshold` | `select tolerance` | magic_wand tolerance, 0-255; color_range takes fuzziness, 0-200, the same range rescaled. |
| `gimp_select x1` | `layer_mask to` | gradient: the fully hidden point. |
| `gimp_select x2` | `layer_mask from` | gradient: the fully shown point. |
| `gimp_select y1` | `layer_mask to` | gradient: the fully hidden point. |
| `gimp_select y2` | `layer_mask from` | gradient: the fully shown point. |
| `gimp_transform_layer absolute` | `transform_layer to` | A move to [x, y], the layer’s top-left corner (anchor top_left, the default). |
| `gimp_transform_layer center_on` | `transform_layer to` | A move to [x, y] with anchor center. |
| `gimp_transform_layer delta` | `transform_layer by` | A move by [dx, dy] in pixels; delta {x, y} is by [x, y]. |
| `ps_add_adjustment_layer bw_tint_hue` | `add_adjustment tint` | The tint is one color, "#rrggbb", in place of hue and saturation. |
| `ps_add_adjustment_layer bw_tint_saturation` | `add_adjustment tint` | The tint is one color, "#rrggbb", in place of hue and saturation. |
| `ps_add_adjustment_layer cm_gray_constant` | `add_adjustment gray` | With monochrome true, gray.constant is the constant. |
| `ps_add_adjustment_layer cm_gray_from_b` | `add_adjustment gray` | With monochrome true, gray.blue is the blue share. |
| `ps_add_adjustment_layer cm_gray_from_g` | `add_adjustment gray` | With monochrome true, gray.green is the green share. |
| `ps_add_adjustment_layer cm_gray_from_r` | `add_adjustment gray` | With monochrome true, gray.red is the red share. |
| `ps_add_adjustment_layer curves_preset` | `add_adjustment preset` | sCurveLight, sCurveMedium and sCurveStrong are s_curve_light, s_curve_medium and s_curve_strong. |
| `ps_add_adjustment_layer gm_tint_color_hex` | `add_adjustment stops` | The tint gradient is three stops: black at 0, the color at 50, white at 100. |
| `ps_add_adjustment_layer grain_amount` | `add_effect amount` | grain. |
| `ps_add_adjustment_layer grain_roughness` | `add_effect roughness` |  |
| `ps_add_adjustment_layer grain_size` | `add_effect grain_size` |  |
| `ps_add_adjustment_layer into_active_group` | `add_adjustment group` | Nesting in the active group needs its name: group names the group to go inside. |
| `ps_add_adjustment_layer pos_levels` | `add_adjustment levels_count` |  |
| `ps_add_fill_layer into_active_group` | `fill group` | Name the group; the old flag meant whichever group was selected. |
| `ps_add_fill_layer offset_x` | `fill offset_percent` |  |
| `ps_add_fill_layer offset_y` | `fill offset_percent` |  |
| `ps_add_fill_layer scale` | `fill scale_percent` |  |
| `ps_add_text_to_object bend` | `text warp` | warp.bend. |
| `ps_add_text_to_object color` | `text color` | One "#rrggbb" string. |
| `ps_add_text_to_object fill` | `text on_object` | on_object.width_share. |
| `ps_add_text_to_object label` | `text on_object` | on_object.label, with op=create. |
| `ps_add_text_to_object max_dimension` | `text on_object` | on_object.max_px. |
| `ps_add_text_to_object object_threshold` | `text on_object` | on_object.min_confidence. |
| `ps_add_text_to_object warp_style` | `text warp` | warp.style: warpArc is arc, warpArcLower is arc_lower, and so on. Leaving it out no longer arcs the text. |
| `ps_apply_adjustment apply_to_active_layer` | `add_effect on_copy` |  |
| `ps_apply_adjustment black_clip` | `add_effect black_clip_percent` |  |
| `ps_apply_adjustment cl_lut_name` | `add_effect lut` |  |
| `ps_apply_adjustment highlight_radius` | `add_effect highlight_radius_px` |  |
| `ps_apply_adjustment shadow_radius` | `add_effect shadow_radius_px` |  |
| `ps_apply_adjustment white_clip` | `add_effect white_clip_percent` |  |
| `ps_apply_camera_raw post_crop_vignette` | `develop vignette` | amount, midpoint, feather and roundness. |
| `ps_compare_regions region_a_bottom` | `compare a` | The rectangle is {x, y, width, height}, not its left, top, right and bottom edges. |
| `ps_compare_regions region_a_left` | `compare a` | The rectangle is {x, y, width, height}, not its left, top, right and bottom edges. |
| `ps_compare_regions region_a_right` | `compare a` | The rectangle is {x, y, width, height}, not its left, top, right and bottom edges. |
| `ps_compare_regions region_a_top` | `compare a` | The rectangle is {x, y, width, height}, not its left, top, right and bottom edges. |
| `ps_compare_regions region_b_bottom` | `compare b` | The rectangle is {x, y, width, height}, not its left, top, right and bottom edges. |
| `ps_compare_regions region_b_left` | `compare b` | The rectangle is {x, y, width, height}, not its left, top, right and bottom edges. |
| `ps_compare_regions region_b_right` | `compare b` | The rectangle is {x, y, width, height}, not its left, top, right and bottom edges. |
| `ps_compare_regions region_b_top` | `compare b` | The rectangle is {x, y, width, height}, not its left, top, right and bottom edges. |
| `ps_copy_to_new_layer into_active_group` | `layer group` | Name the group. |
| `ps_create_document resolution` | `new_canvas ppi` | Pixels per inch, 1-2400, default 72 as before. |
| `ps_develop_raw auto` | `develop auto_tone` | The group is the one switch. |
| `ps_develop_raw basic` | `develop exposure` | Every key keeps its name: exposure, contrast, highlights, shadows, whites, blacks, texture, clarity, dehaze, vibrance, saturation, tint, shadow_tint; temperature is temperature_kelvin and white_balance names a preset. |
| `ps_develop_raw bw` | `develop black_and_white` | convert_to_grayscale. |
| `ps_develop_raw crop` | `develop crop` | left, top, right, bottom, angle_degrees and enabled (has_crop). |
| `ps_develop_raw curve` | `develop tone_curve` | curve, curve_red, curve_green and curve_blue are rgb, red, green and blue. |
| `ps_develop_raw effects` | `develop vignette` | post_crop_vignette is vignette amount; the grain keys are grain. |
| `ps_develop_raw geometry` | `develop upright` | upright by name (guided too); the manual keys are perspective. |
| `ps_develop_raw lens` | `develop lens` | lens_profile_enable is lens_profile; lens takes distortion and the defringe amounts. |
| `ps_develop_raw profile` | `develop camera_profile` | The profile by name. |
| `ps_develop_raw split_tone` | `develop color_grade` | shadow and highlight hue and saturation, and balance. |
| `ps_edit_object all` | `retouch object` | all is object.which=all. |
| `ps_edit_object amount` | `add_effect radius_px` | blur_background’s blur is add_effect type=gaussian_blur on the inverted named-object selection; spotlight’s darkening is an add_adjustment there. |
| `ps_edit_object label` | `retouch object` | object.label; remove is op=fill with object, and around=box replaces the box as remove did. |
| `ps_edit_object max_dimension` | `retouch object` | object.max_px. |
| `ps_edit_object object_threshold` | `retouch object` | object.min_confidence. |
| `ps_export compression` | `export_photo png_compression` | .png only, 0-9. |
| `ps_filter angle_1` | `add_effect screen_angles_degrees` |  |
| `ps_filter angle_2` | `add_effect screen_angles_degrees` |  |
| `ps_filter angle_3` | `add_effect screen_angles_degrees` |  |
| `ps_filter angle_4` | `add_effect screen_angles_degrees` |  |
| `ps_filter apply_to_active_layer` | `add_effect on_copy` | false (the old default) is on_copy true. |
| `ps_filter as_smart_filter` | `add_effect smart` |  |
| `ps_filter blend_mode` | `manage_filters blend_mode` | op set_blend. |
| `ps_filter center_x` | `add_effect center_percent` |  |
| `ps_filter center_y` | `add_effect center_percent` |  |
| `ps_filter conversion` | `add_effect polar_conversion` |  |
| `ps_filter displacement_map` | `add_effect map_fit` |  |
| `ps_filter edge` | `add_effect contour_edge` |  |
| `ps_filter enabled` | `manage_filters op` | show or hide. |
| `ps_filter generators` | `add_effect wave_generators` |  |
| `ps_filter height` | `add_effect relief_height_px` |  |
| `ps_filter highlight_radius` | `add_effect highlight_radius_px` |  |
| `ps_filter highlight_tonal_width` | `add_effect highlight_width` |  |
| `ps_filter horizontal` | `add_effect shift_px` |  |
| `ps_filter index` | `manage_filters filter_id` |  |
| `ps_filter iris_blade_curvature` | `add_effect iris_curvature` |  |
| `ps_filter iris_rotation` | `add_effect iris_rotation_degrees` |  |
| `ps_filter level` | `add_effect contour_level` |  |
| `ps_filter light_direction` | `add_effect light_direction_degrees` |  |
| `ps_filter lighting_on` | `add_effect lighting` |  |
| `ps_filter method` | `add_effect style` |  |
| `ps_filter mode` | `add_effect style` | The variant of pixelate, distort, stylize and render; for other, denoise and blur it is the type itself. |
| `ps_filter monochromatic` | `add_effect monochrome` |  |
| `ps_filter motion_angle` | `add_effect angle_degrees` |  |
| `ps_filter noise_amount` | `add_effect amount` | lens_blur noise. |
| `ps_filter noise_distribution` | `add_effect distribution` |  |
| `ps_filter noise_monochromatic` | `add_effect monochrome` |  |
| `ps_filter number` | `add_effect tile_count` |  |
| `ps_filter offset` | `add_effect tile_offset_percent` |  |
| `ps_filter op` | `manage_filters op` | list, set_visibility (show, hide), set_blend and remove; apply is add_effect. |
| `ps_filter preserve` | `add_effect preserve_shape` |  |
| `ps_filter quality` | `add_effect render_quality` |  |
| `ps_filter random_seed` | `add_effect seed` |  |
| `ps_filter remove_mode` | `add_effect remove_blur` |  |
| `ps_filter scale_horizontal` | `add_effect horizontal_scale` |  |
| `ps_filter scale_vertical` | `add_effect vertical_scale` |  |
| `ps_filter shadow_radius` | `add_effect shadow_radius_px` |  |
| `ps_filter shadow_tonal_width` | `add_effect shadow_width` |  |
| `ps_filter size` | `add_effect ripple_size` |  |
| `ps_filter vertical` | `add_effect shift_px` |  |
| `ps_get_layer_bounds_diff target_bottom` | `compare region` | The rectangle is {x, y, width, height}, not its left, top, right and bottom edges. |
| `ps_get_layer_bounds_diff target_left` | `compare region` | The rectangle is {x, y, width, height}, not its left, top, right and bottom edges. |
| `ps_get_layer_bounds_diff target_right` | `compare region` | The rectangle is {x, y, width, height}, not its left, top, right and bottom edges. |
| `ps_get_layer_bounds_diff target_top` | `compare region` | The rectangle is {x, y, width, height}, not its left, top, right and bottom edges. |
| `ps_group confirm` | `layer layer` | ungroup names the group in layer and is itself the confirmation; there is no flag to leave off. |
| `ps_group into_active_group` | `layer group` | Nesting in the active group needs its name: group names the group to go inside. |
| `ps_group parent_group` | `layer group` |  |
| `ps_move_layer_to_position layer_to_move` | `layer layer` |  |
| `ps_path apply_to_active_layer` | `path in_place` |  |
| `ps_path closed` | `path closed` | Its op (create_from_placement) is retired; path op=create takes closed. |
| `ps_path mode` | `path blend_mode` | fill only. |
| `ps_relight original_lighting` | `relight original_light_pct` | How much of the photo’s own light stays, in percent. |
| `ps_retouch heal_smooth_factor` | `retouch smoothing` |  |
| `ps_retouch offset_x` | `retouch offset_px` | offset_px is [dx, dy]; offset_x is its first number. |
| `ps_retouch offset_y` | `retouch offset_px` | offset_px is [dx, dy]; offset_y is its second number. |
| `ps_retouch patch_color` | `retouch color_amount` |  |
| `ps_retouch transparent` | `retouch respect_transparency` |  |
| `ps_shape into_active_group` | `shape group` | Name the group. |
| `ps_transform_layer center_anchor` | `transform_layer anchor` | center_anchor false is anchor top_left; true is the default, center. |
| `ps_transform_layer mode` | `transform_layer cover` | fit with mode fill is cover true; mode fit is the default. |

## Removed

| Old call or field | Why, and what to use |
| --- | --- |
| `gimp_layer op=select` | Every verb call names its layer; none acts on "the selected one". |
| `ps_detect_landmarks`, any call the 2.0 tool can't take | Face landmarks came from the removed face mesh. find_objects gives a box around each face. |
| `ps_document op=activate` | Every verb call names its document; none acts on "the active one". |
| `ps_edit_object`, any call the 2.0 tool can't take | remove is retouch op=fill with object. blur_background and spotlight are two calls: select mode=named_object with the label and invert true, then add_effect type=gaussian_blur (blur_background) or a darker add_adjustment (spotlight). |
| `ps_path op=create_from_placement` | placement went with the removed local models; path create takes points read from a preview or a find_objects box. |
| `ps_path op=save` | A path the verb makes is saved under its name as it is made, and stroke, fill and to_selection use the unsaved work path when no path is named, so nothing needs saving first. |
| `ps_resolve_placement`, any call the 2.0 tool can't take | Placement by named anchors is retired. Give points or a box directly: read them from a preview, or take a box from find_objects. |
| `ps_select_by_reference`, any call the 2.0 tool can't take | Its named regions came from the removed classical mask recipes. select mode=sky and mode=subject use Photoshop’s own AI; for anything else, look at a preview and use select mode=object with a region. |
| `ps_select_by_reference target=above_horizon` | read_scene gives the horizon line; select mode=rectangle above it, then soften the edge with modify_selection feather. |
| `ps_select_by_reference target=face` | find_objects kind=faces gives each face’s box; pass it as region to select mode=object. |
| `ps_select_by_reference target=face_brows` | Face parts came from the removed face mesh. For skin, select mode=skin_tones; for one face, find_objects kind=faces, then select mode=object with its box. |
| `ps_select_by_reference target=face_cheeks` | Face parts came from the removed face mesh. For skin, select mode=skin_tones; for one face, find_objects kind=faces, then select mode=object with its box. |
| `ps_select_by_reference target=face_eyes` | Face parts came from the removed face mesh. For skin, select mode=skin_tones; for one face, find_objects kind=faces, then select mode=object with its box. |
| `ps_select_by_reference target=face_lips` | Face parts came from the removed face mesh. For skin, select mode=skin_tones; for one face, find_objects kind=faces, then select mode=object with its box. |
| `ps_select_by_reference target=face_nose` | Face parts came from the removed face mesh. For skin, select mode=skin_tones; for one face, find_objects kind=faces, then select mode=object with its box. |
| `ps_select_by_reference target=face_skin` | Face parts came from the removed face mesh. For skin, select mode=skin_tones; for one face, find_objects kind=faces, then select mode=object with its box. |
| `ps_select_by_reference target=face_teeth` | Face parts came from the removed face mesh. For skin, select mode=skin_tones; for one face, find_objects kind=faces, then select mode=object with its box. |
| `ps_select_by_reference target=face_under_eye` | Face parts came from the removed face mesh. For skin, select mode=skin_tones; for one face, find_objects kind=faces, then select mode=object with its box. |
| `ps_select_by_reference target=foliage` | select mode=color_range with the foliage’s color read from a preview. |
| `ps_select_by_reference target=ground` | select mode=color_range with the ground’s color read from a preview, or select mode=object with a box around it. |
| `ps_select_by_reference target=highlights` | select mode=luminance_range with range=highlights. |
| `ps_select_by_reference target=shadows` | select mode=luminance_range with range=shadows. |
| `ps_select_by_reference target=skin` | select mode=skin_tones selects skin with Photoshop’s skin-tone color range. |
| `ps_select_by_reference target=sky` | select mode=sky makes it with Photoshop’s own Select Sky. |
| `ps_select_by_reference target=subject` | select mode=subject uses Photoshop’s Select Subject; for one of several, select mode=named_object with label and which. |
| `ps_select_face_feature`, any call the 2.0 tool can't take | Face parts came from the removed face mesh model. |
| `ps_select_object`, any call the 2.0 tool can't take | Point and foreground prompts, and picks by confidence rank, used the removed local mask model. A label is select mode=named_object; a box is select mode=object. |
| `ps_select_subject_instance`, any call the 2.0 tool can't take | save_as is gone: select mode=named_object takes label and which, and the selection can be saved afterwards. |
| `ps_warp_layer_along`, any call the 2.0 tool can't take | Warping along a curve, around a point or toward a point took a named placement, and the placement resolver is retired. Select the shape the layer should take and use warp_layer mode=outline, or describe the bend with mode=mesh lift and bend_at. |
| `ps_warp_layer_region`, any call the 2.0 tool can't take | Warping along a curve, around a point or toward a point took a named placement, and the placement resolver is retired. Select the shape the layer should take and use warp_layer mode=outline, or describe the bend with mode=mesh lift and bend_at. |
| `ps_warp_layer_to`, any call the 2.0 tool can't take | Warping along a curve, around a point or toward a point took a named placement, and the placement resolver is retired. Select the shape the layer should take and use warp_layer mode=outline, or describe the bend with mode=mesh lift and bend_at. |
| `ps_add_adjustment_layer cl_lut_type` | Only 3D LUTs (.cube and .3dl), the old default, load; abstract and device-link profiles are color management outside add_adjustment. |
| `ps_close_document name` | Every verb call names its document by id; close_photo takes the id that open_photo and inspect give. |
| `ps_crop_document placement` | Placement aimed a call by named anchors through the placement resolver, which is retired. Give the points or the box directly: read them from a preview, or take a box from find_objects. |
| `ps_document name` | It named the document for ps_document op=activate, which is retired: every verb call names its document. |
| `ps_filter center_placement` | Placement aimed a call by named anchors through the placement resolver, which is retired. Give the points or the box directly: read them from a preview, or take a box from find_objects. |
| `ps_path placement` | Placement aimed a call by named anchors through the placement resolver, which is retired. Give the points or the box directly: read them from a preview, or take a box from find_objects. |
| `ps_read_scene composition_context` | It fed the removed region recipes. inspect and a preview give the picture’s layout. |
| `ps_read_scene save_regions` | It saved the named regions of the removed mask recipes as channels; select makes each region now, and saved_selection save keeps one. |
| `ps_retouch destination_placement` | Placement aimed a call by named anchors through the placement resolver, which is retired. Give the points or the box directly: read them from a preview, or take a box from find_objects. |
| `ps_retouch source_placement` | Placement aimed a call by named anchors through the placement resolver, which is retired. Give the points or the box directly: read them from a preview, or take a box from find_objects. |
| `ps_select_by_reference composition_context` | The whole tool is retired; it fed the removed region recipes. |
| `ps_select_by_reference instance` | The whole tool is retired; select mode=named_object takes which. |
| `ps_select_by_reference label` | The whole tool is retired (its named regions came from the removed mask recipes); select mode=named_object takes a label. |
| `ps_select_by_reference max_dimension` | The whole tool is retired; select works at the document’s own size. |
| `ps_select_by_reference refresh` | The whole tool is retired; select runs fresh each call. |
| `ps_select placement` | Placement aimed a call by named anchors through the placement resolver, which is retired. Give the points or the box directly: read them from a preview, or take a box from find_objects. |
| `ps_shape placement` | Placement aimed a call by named anchors through the placement resolver, which is retired. Give the points or the box directly: read them from a preview, or take a box from find_objects. |
| `ps_transform_layer placement` | Placement aimed a call by named anchors through the placement resolver, which is retired. Give the points or the box directly: read them from a preview, or take a box from find_objects. |

## Not in a 2.0 tool yet

These still run under the old name.

_None._

## Kept under their own names

- `execute_script`
- `list_folder`
- `report_problem`
