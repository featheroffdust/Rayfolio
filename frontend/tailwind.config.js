const pageFonts = [
  "Inter",
  '"Noto Sans SC"',
  '"Noto Sans SC Light"',
  "sans-serif",
];

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: ["class"],
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        "selected-foreground": "var(--selected-foreground)",
        "subtle-foreground": "var(--subtle-foreground)",
        "disabled-foreground": "var(--disabled-foreground)",
        "link-foreground": "var(--link-foreground)",
        surface: {
          DEFAULT: "hsl(var(--surface))",
          muted: "hsl(var(--surface-muted))",
          canvas: "hsl(var(--surface-canvas))",
        },
        panel: {
          header: "var(--panel-header)",
          sidebar: "var(--panel-sidebar)",
          inspector: "var(--panel-inspector)",
          tabbar: "var(--panel-tabbar)",
          toolbar: "var(--panel-toolbar)",
          agent: "var(--panel-agent)",
          console: "var(--panel-console)",
        },
        chat: {
          user: "var(--chat-user-bg)",
          "user-border": "var(--chat-user-border)",
          "user-fg": "var(--chat-user-fg)",
          ai: "var(--chat-ai-bg)",
          "ai-border": "var(--chat-ai-border)",
        },
        softblue: {
          bg: "var(--softblue-bg)",
          hover: "var(--softblue-hover)",
          border: "var(--softblue-border)",
          fg: "var(--softblue-fg)",
        },
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
      },
      textColor: {
        primary: {
          DEFAULT: "hsl(var(--primary-text, var(--primary)))",
          foreground: "hsl(var(--primary-foreground))",
        },
      },
      borderRadius: {
        lg: "0.5rem",
        md: "0.375rem",
        sm: "0.25rem",
      },
      fontFamily: {
        sans: pageFonts,
        serif: ['"Anthropic Serif Web Text"', '"Noto Sans SC"', '"Noto Sans SC Light"', "serif"],
        mono: pageFonts,
      },
      fontWeight: {
        light: "300",
        normal: "400",
        medium: "500",
        semibold: "600",
        bold: "700",
      },
    },
  },
  plugins: [],
};
