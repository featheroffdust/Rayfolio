import type { ThemeMode } from "@/types/workbench";
import { cn } from "@/lib/utils";

const rayfolioLightUrl = "/logo_rayfolio.png";
const rayfolioNightUrl = "/logo_rayfolio_night.png";

interface RayfolioWordmarkProps {
  theme: ThemeMode;
  className?: string;
}

export function RayfolioWordmark({ theme, className }: RayfolioWordmarkProps) {
  const isDark = theme === "dark";

  return (
    <img
      src={isDark ? rayfolioNightUrl : rayfolioLightUrl}
      alt="Rayfolio"
      draggable={false}
      style={
        isDark
          ? {
              transform: "translateY(0.65%) scale(0.953)",
              transformOrigin: "center",
            }
          : undefined
      }
      className={cn(
        "block h-[30px] aspect-[3/1] w-auto shrink-0 object-contain select-none",
        className
      )}
    />
  );
}
