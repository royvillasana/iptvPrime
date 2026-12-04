fn main() {
    // Al declarar comandos en el manifiesto, TODOS los comandos de la app pasan a exigir permiso explícito en
    // capabilities/*.json: la ventana principal los tiene todos (default.json) y las ventanas de Netflix/Disney+
    // (URL remota) solo `platform_report` (platforms.json). La lista debe coincidir con generate_handler! de lib.rs.
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&["get_status", "set_config", "reload", "get_groups", "search_now", "search_later", "get_channel", "categories_now", "get_grid", "get_facets_filtered", "start_stream", "stop_stream", "open_external", "open_platform", "platform_hide", "platform_report", "platforms_list", "reminders_list", "reminders_set", "reminders_remove", "channel_frame", "sportsdb_team", "vod_categories", "vod_list", "vod_info", "vod_url", "vod_meta_progress", "fetch_subs", "tmdb", "fav_lists", "fav_create", "fav_rename", "fav_delete", "fav_set", "person_photo", "espn", "history_list", "history_set", "history_remove", "channel_by_url", "sports_events"])),
    )
    .expect("fallo al preparar la compilación de Tauri");
}
