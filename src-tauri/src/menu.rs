use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Runtime};

pub fn build_app_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let about = PredefinedMenuItem::about(app, Some("关于 PodEcho"), None)?;
    let hide = PredefinedMenuItem::hide(app, Some("隐藏 PodEcho"))?;
    let hide_others = PredefinedMenuItem::hide_others(app, Some("隐藏其他"))?;
    let show_all = PredefinedMenuItem::show_all(app, Some("全部显示"))?;
    let quit = PredefinedMenuItem::quit(app, Some("退出 PodEcho"))?;

    let app_submenu = Submenu::with_items(
        app,
        "PodEcho",
        true,
        &[
            &about,
            &PredefinedMenuItem::separator(app)?,
            &hide,
            &hide_others,
            &show_all,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;

    let undo = PredefinedMenuItem::undo(app, Some("撤销"))?;
    let redo = PredefinedMenuItem::redo(app, Some("重做"))?;
    let cut = PredefinedMenuItem::cut(app, Some("剪切"))?;
    let copy = PredefinedMenuItem::copy(app, Some("复制"))?;
    let paste = PredefinedMenuItem::paste(app, Some("粘贴"))?;
    let select_all = PredefinedMenuItem::select_all(app, Some("全选"))?;

    let edit_submenu = Submenu::with_items(
        app,
        "编辑",
        true,
        &[
            &undo,
            &redo,
            &PredefinedMenuItem::separator(app)?,
            &cut,
            &copy,
            &paste,
            &select_all,
        ],
    )?;

    let minimize = PredefinedMenuItem::minimize(app, Some("最小化"))?;
    let close = PredefinedMenuItem::close_window(app, Some("关闭窗口"))?;
    let quick_find = MenuItem::with_id(app, "quick_find", "快速查找资源", true, Some("CmdOrCtrl+K"))?;

    let view_submenu = Submenu::with_items(app, "导航", true, &[&quick_find])?;
    let window_submenu = Submenu::with_items(app, "窗口", true, &[&minimize, &close])?;

    Menu::with_items(
        app,
        &[&app_submenu, &edit_submenu, &view_submenu, &window_submenu],
    )
}
