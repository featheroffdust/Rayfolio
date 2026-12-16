import {
  ChevronDown,
  ImagePlus,
  Moon,
  PanelBottom,
  PanelLeft,
  PanelRight,
  RotateCcw,
  Settings,
  Sun,
  X,
} from "lucide-react";
import { useRef, useState } from "react";
import { RayfolioWordmark } from "./RayfolioWordmark";
import type { WorkspaceBackground } from "./useWorkspaceBackground";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import type {
  ModelStatusInfo,
  PanelLayoutState,
  ThemeMode,
} from "@/types/workbench";
import { cn } from "@/lib/utils";

const logoLightUrl = "/logo.png";
const logoNightUrl = "/logo_night.png";

interface TopTitleBarProps {
  background: WorkspaceBackground;
  workspaceName: string;
  libraryName: string;
  theme: ThemeMode;
  layout: PanelLayoutState;
  modelStatus?: ModelStatusInfo | null;
  onToggleTheme: () => void;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  onToggleBottom: () => void;
  onResetLayout: () => void;
}

export function TopTitleBar({
  background,
  workspaceName,
  libraryName,
  theme,
  layout,
  modelStatus,
  onToggleTheme,
  onToggleLeft,
  onToggleRight,
  onToggleBottom,
  onResetLayout,
}: TopTitleBarProps) {
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const imageInput = useRef<HTMLInputElement>(null);
  const activeLogoUrl = theme === "dark" ? logoNightUrl : logoLightUrl;

  return (
    <>
      <header className="top-header h-10 shrink-0 bg-panel-header px-3 flex items-center justify-between">
        {/* Left: Brand & Workspace Context */}
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex items-center gap-1.5 shrink-0">
            <div className="h-7 w-7 shrink-0 flex items-center justify-center overflow-hidden">
              <img
                src={activeLogoUrl}
                alt="Rayfolio Logo"
                draggable={false}
                className="h-10 w-10 max-w-none object-contain select-none"
              />
            </div>
            <RayfolioWordmark theme={theme} />
          </div>

          <span className="text-border select-none">/</span>

          <div className="relative">
            <button
              type="button"
              onClick={() => setWorkspaceMenuOpen((prev) => !prev)}
              aria-expanded={workspaceMenuOpen}
              className={cn(
                "inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground transition-colors",
                workspaceMenuOpen && "glass-selected"
              )}
              title="查看当前研究空间信息"
            >
              <span className="truncate max-w-[180px]">{workspaceName}</span>
              <Badge variant="outline" className="font-mono text-[10px]">
                {libraryName}
              </Badge>
              <ChevronDown className="h-3 w-3 opacity-70" />
            </button>

            {workspaceMenuOpen && (
              <>
                <div
                  className="fixed inset-0 z-30"
                  onClick={() => setWorkspaceMenuOpen(false)}
                />
                <div className="absolute left-0 top-full mt-1 z-40 w-72 rounded-md border border-border bg-surface p-2.5 shadow-sm">
                  <div className="text-xs font-medium text-foreground mb-1">
                    当前研究空间
                  </div>
                  <div className="text-[11.5px] text-muted-foreground space-y-1">
                    <div className="flex justify-between">
                      <span>空间名称</span>
                      <span className="font-medium text-foreground">
                        {workspaceName}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span>默认文献库</span>
                      <span className="font-mono text-foreground">
                        {libraryName}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span>工作台版本</span>
                      <span className="font-mono text-foreground">
                        V0.1 · Stage 2
                      </span>
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Right: Panel Toggles, Theme Switch, Settings */}
        <div className="flex items-center gap-1">
          <div
            className="hidden sm:flex items-center gap-0.5 mr-1.5 pr-2 border-r border-border"
            aria-label="面板显隐控制"
          >
            <Button
              variant="ghost"
              size="icon"
              onClick={onToggleLeft}
              aria-pressed={!layout.leftCollapsed}
              title={layout.leftCollapsed ? "展开左侧文献栏" : "折叠左侧文献栏"}
              className={cn(
                !layout.leftCollapsed && "glass-selected"
              )}
            >
              <PanelLeft className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={onToggleBottom}
              aria-pressed={!layout.bottomCollapsed}
              title={
                layout.bottomCollapsed
                  ? "展开底部实验控制台"
                  : "折叠底部实验控制台"
              }
              className={cn(
                !layout.bottomCollapsed && "glass-selected"
              )}
            >
              <PanelBottom className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={onToggleRight}
              aria-pressed={!layout.rightCollapsed}
              title={
                layout.rightCollapsed
                  ? "展开右侧 Research Agent"
                  : "折叠右侧 Research Agent"
              }
              className={cn(
                !layout.rightCollapsed && "glass-selected"
              )}
            >
              <PanelRight className="h-3.5 w-3.5" />
            </Button>
          </div>

          <Button
            variant="ghost"
            size="icon"
            onClick={onToggleTheme}
            title={theme === "light" ? "切换至深色主题" : "切换至浅色主题"}
            aria-label="切换主题"
          >
            {theme === "light" ? (
              <Moon className="h-3.5 w-3.5" />
            ) : (
              <Sun className="h-3.5 w-3.5" />
            )}
          </Button>

          <Button
            variant="ghost"
            size="icon"
            onClick={() => setSettingsOpen(true)}
            title="工作台设置"
            aria-label="工作台设置"
          >
            <Settings className="h-3.5 w-3.5" />
          </Button>
        </div>
      </header>

      {/* Settings Dialog */}
      {settingsOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/15 p-4">
          <div role="dialog" aria-label="工作台设置" className="w-full max-w-md max-h-full overflow-auto rounded-xl border border-border bg-surface p-4 shadow-md">
            <div className="flex items-center justify-between pb-2.5 border-b border-border">
              <h2 className="text-sm font-semibold text-foreground">
                Rayfolio 工作台设置
              </h2>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setSettingsOpen(false)}
                aria-label="关闭设置"
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>

            <div className="py-3 space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-medium text-foreground">界面主题</div>
                  <div className="text-muted-foreground text-[11px]">
                    切换浅色科研阅读模式与深色夜间模式
                  </div>
                </div>
                <Button variant="outline" size="sm" onClick={onToggleTheme}>
                  {theme === "light" ? (
                    <>
                      <Moon className="h-3.5 w-3.5" />
                      切换深色
                    </>
                  ) : (
                    <>
                      <Sun className="h-3.5 w-3.5" />
                      切换浅色
                    </>
                  )}
                </Button>
              </div>

              <section className="space-y-2 border-t border-border pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-medium text-foreground">工作台背景</h3>
                    <p className="text-muted-foreground text-[11px]">
                      JPG、PNG、WebP，最大 20 MB，仅保存在此浏览器
                    </p>
                  </div>
                  <input
                    ref={imageInput}
                    hidden
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    aria-label="选择背景图"
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = "";
                      if (file) void background.changeImage(file);
                    }}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={background.busy}
                    onClick={() => imageInput.current?.click()}
                  >
                    <ImagePlus className="h-3.5 w-3.5" />
                    {background.url ? "更换背景图" : "上传背景图"}
                  </Button>
                </div>
                {background.url && (
                  <div className="flex items-center gap-3">
                    <img src={background.url} alt="背景预览" className="h-10 w-16 rounded-md object-cover" />
                    <label className="flex min-w-0 flex-1 flex-col gap-1 text-[11px]">
                      <span className="flex items-center justify-between">
                        背景可见度
                        <span className="text-muted-foreground tabular-nums">{background.visibility}%</span>
                      </span>
                      <input
                        type="range"
                        aria-label="背景可见度"
                        min="10"
                        max="100"
                        value={background.visibility}
                        onChange={(e) => background.changeVisibility(e.target.valueAsNumber)}
                        className="w-full cursor-pointer accent-primary"
                      />
                    </label>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={background.busy}
                      onClick={() => void background.changeImage(null)}
                    >
                      <RotateCcw className="h-3 w-3" />
                      恢复默认背景
                    </Button>
                  </div>
                )}
                {background.error && <p role="alert" className="text-red-600 dark:text-red-400">{background.error}</p>}
              </section>

              <div className="flex items-center justify-between pt-2 border-t border-border">
                <div>
                  <div className="font-medium text-foreground">
                    面板尺寸与布局
                  </div>
                  <div className="text-muted-foreground text-[11px]">
                    当前左栏 {Math.round(layout.leftWidth)}px · 右栏{" "}
                    {Math.round(layout.rightWidth)}px
                  </div>
                </div>
                <Button variant="outline" size="sm" onClick={onResetLayout}>
                  <RotateCcw className="h-3.5 w-3.5" />
                  重置默认宽度
                </Button>
              </div>

              <div className="pt-2 border-t border-border space-y-1.5">
                <div className="font-medium text-foreground">
                  后端服务与模型状态
                </div>
                <div className="rounded border border-border bg-surface-muted p-2.5 text-[11.5px] text-muted-foreground space-y-1 leading-relaxed">
                  <div className="flex justify-between">
                    <span>LLM 接口状态</span>
                    <span className="font-medium text-foreground">
                      {modelStatus?.configured
                        ? `已配置 (${modelStatus.defaultModel})`
                        : "未检测到 API Key"}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>服务端点</span>
                    <span className="font-mono text-foreground truncate max-w-[210px]">
                      {modelStatus?.baseUrl ?? "未连接"}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Embedding 模型</span>
                    <span className="font-mono text-foreground">
                      {modelStatus?.embedModel ?? "BAAI/bge-m3"}{" "}
                      {modelStatus?.embedCached ? "(本地缓存)" : ""}
                    </span>
                  </div>
                  <p className="pt-1 text-[11px] border-t border-border/60">
                    API Key 由本地后端 <code className="font-mono">.env</code>{" "}
                    安全托管，绝不向前端暴露。
                  </p>
                </div>
              </div>
            </div>

            <div className="flex justify-end pt-2 border-t border-border">
              <Button size="sm" onClick={() => setSettingsOpen(false)}>
                完成
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
