import * as React from "react";
import { cn } from "@/lib/utils";

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "default" | "secondary" | "outline" | "ghost";
  size?: "default" | "sm" | "xs" | "icon";
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = "default", size = "default", ...props }, ref) => {
    const variantClasses: Record<NonNullable<ButtonProps["variant"]>, string> = {
      default:
        "bg-softblue-bg text-softblue-fg border border-softblue-border hover:bg-softblue-hover shadow-none",
      secondary:
        "bg-secondary text-secondary-foreground border border-softblue-border/60 hover:bg-softblue-bg",
      outline:
        "border border-border bg-surface text-foreground hover:bg-muted",
      ghost:
        "bg-transparent text-muted-foreground hover:bg-muted hover:text-selected-foreground",
    };

    const sizeClasses: Record<NonNullable<ButtonProps["size"]>, string> = {
      default: "h-8 px-3 py-1.5 text-[12.5px]",
      sm: "h-7 px-2.5 text-xs",
      xs: "h-6 px-2 text-[11px]",
      icon: "h-7 w-7 p-0",
    };

    return (
      <button
        ref={ref}
        className={cn(
          "inline-flex items-center justify-center gap-1.5 rounded-md font-medium transition-colors",
          "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
          "disabled:pointer-events-none disabled:text-disabled-foreground",
          variantClasses[variant],
          sizeClasses[size],
          className
        )}
        {...props}
      />
    );
  }
);
Button.displayName = "Button";
