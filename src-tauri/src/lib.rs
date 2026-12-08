mod commands;
mod kubeconfig;
#[cfg(target_os = "macos")]
mod menu;

use commands::AppState;
use tauri::{Emitter, Manager, RunEvent};

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(AppState::new())
        .setup(|app| {
            #[cfg(target_os = "macos")]
            {
                let app_menu = menu::build_app_menu(app.handle())?;
                app.set_menu(app_menu)?;
                app.on_menu_event(|app_handle, event| {
                    match event.id().as_ref() {
                        "quick_find" => {
                            let _ = app_handle.emit("podecho://quick-find", ());
                        }
                        "new_tab" => {
                            let _ = app_handle.emit("podecho://new-tab", ());
                        }
                        "close_tab" => {
                            let _ = app_handle.emit("podecho://close-tab", ());
                        }
                        "toggle_sidebar" => {
                            let _ = app_handle.emit("podecho://toggle-sidebar", ());
                        }
                        "check_updates" => {
                            let _ = app_handle.emit("podecho://check-update", ());
                        }
                        _ => {}
                    }
                });
            }
            let _ = app;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::check_environment,
            commands::set_kubectl_path,
            commands::get_preferences,
            kubeconfig::choose_kubeconfig_file,
            kubeconfig::choose_kubectl_binary,
            kubeconfig::inspect_system_kubeconfig,
            kubeconfig::inspect_kubeconfig_file,
            kubeconfig::import_clusters,
            kubeconfig::add_cluster_from_yaml,
            kubeconfig::add_cluster_manual,
            kubeconfig::export_cluster_preview,
            kubeconfig::get_kubeconfig_detail,
            kubeconfig::test_cluster_connection,
            kubeconfig::update_kubeconfig,
            kubeconfig::activate_kubeconfig,
            kubeconfig::remove_kubeconfig,
            kubeconfig::save_cluster_group,
            kubeconfig::delete_cluster_group,
            commands::save_last_selection,
            commands::add_custom_namespace,
            commands::list_contexts,
            commands::list_namespaces,
            commands::list_resources,
            commands::list_target_events,
            commands::get_resource_yaml,
            commands::describe_resource,
            commands::start_log_stream,
            commands::stop_log_stream,
            commands::copy_log_selection,
            commands::get_log_context_window,
            commands::save_exclude_terms,
            commands::copy_plain_text,
            commands::check_deployment_restart_permission,
            commands::trigger_deployment_rollout_restart,
            commands::cancel_rollout_tracking,
            commands::check_pod_delete_permission,
            commands::restart_pod_direct,
            commands::toggle_pinned_target,
            commands::list_services,
            commands::list_network_topology,
            commands::start_namespace_watch,
            commands::stop_namespace_watch,
            commands::start_dynamic_watch,
            commands::stop_dynamic_watch,
            commands::discover_api_resources,
            commands::list_dynamic_resources,
            commands::get_dynamic_resource_yaml,
            commands::describe_dynamic_resource,
            commands::get_pod_metrics,
            commands::get_node_metrics,
            commands::search_global_resources,
            commands::list_connected_sessions,
            commands::disconnect_cluster_session,
            commands::export_diagnostic_bundle,
            commands::probe_local_port,
            commands::list_port_forwards,
            commands::start_port_forward,
            commands::stop_port_forward,
            commands::start_terminal_session,
            commands::write_terminal_input,
            commands::resize_terminal_session,
            commands::close_terminal_session,
            commands::open_local_forward_url,
            commands::open_external_url,
            commands::cleanup_before_relaunch,
        ])
        .build(tauri::generate_context!())
        .expect("error while building PodEcho");

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
            let state = app_handle.state::<AppState>();
            let manager = state.stream_manager.clone();
            let tracker = state.rollout_tracker.clone();
            let pf_manager = state.port_forward_manager.clone();
            let term_manager = state.terminal_manager.clone();
            let watch_manager = state.watch_manager.clone();
            tauri::async_runtime::block_on(async move {
                watch_manager.stop_all().await;
                term_manager.stop_all().await;
                pf_manager.stop_all().await;
                tracker.stop().await;
                manager.stop().await;
            });
        }
    });
}
