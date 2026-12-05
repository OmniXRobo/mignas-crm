# Design Tokens

Status: v3 · 2026-12-05 (Mignas). **Option A is now "Mignas Navy and Gold"**, built from the Mignas logo colours (navy `#0B2A5B`, gold `#C9A24A`), and is the default. Its internal key stays `classic-green` so saved preferences keep working. All four options ship as user-selectable themes (Settings → Appearance), so this choice only sets the default. Implemented in `packages/ui/tokens`.

Preview: https://claude.ai/artifact/Y74wG8NGXY29c4F3tuzczo

The logo keeps its own navy and gold in every theme (never recoloured). The green theme copies the WhatsApp Business layout and colour _feel_ only; no Meta logo, name, icon files or wallpaper art.

## Token roles

| Token                          | Meaning                                                                                                                                                           |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bg`                           | app background                                                                                                                                                    |
| `rail` / `railtext` / `railon` | far-left navigation rail, its icons, active item                                                                                                                  |
| `list` / `rowsel` / `line`     | chat list and panel surfaces, selected row, dividers                                                                                                              |
| `text` / `muted`               | primary and secondary text                                                                                                                                        |
| `hd`                           | conversation header and composer bar                                                                                                                              |
| `wall` / `doodle`              | chat wallpaper and our travel-doodle pattern tint                                                                                                                 |
| `in` / `out`                   | inbound and outbound bubbles                                                                                                                                      |
| `outMuted`                     | times, sender and captions on outbound bubbles: the theme's muted colour in light mode, `#C5D6D1` in dark mode (muted grey is too faint on the dark green bubble) |
| `note` / `noteb` / `notet`     | internal-note bubble, dashed border, text                                                                                                                         |
| `tick`                         | read ticks, agent name on outbound                                                                                                                                |
| `badge` / `badget`             | unread badge and its text; progress fill                                                                                                                          |
| `btn` / `btnt`                 | primary button and its text; active filter chip                                                                                                                   |
| `warn`                         | SLA-at-risk text                                                                                                                                                  |

## Option A · Mignas Navy and Gold (default)

Source of truth: `packages/ui/src/tokens.ts` (`classic-green` key). Contrast is checked by `pnpm --filter @flydesk/ui test`.

| Token                    | Light                             | Dark                              |
| ------------------------ | --------------------------------- | --------------------------------- |
| bg / surface / surface2  | `#F5F6F8` / `#FFFFFF` / `#EEF1F6` | `#0A1220` / `#0F1A2C` / `#18263D` |
| rail / railtext / railon | `#EEF1F6` / `#52607A` / `#F3E7C6` | `#18263D` / `#AEB9CB` / `#2E2814` |
| line                     | `#DDE2EA`                         | `#263652`                         |
| text / muted             | `#0F1B2D` / `#52607A`             | `#E8ECF3` / `#94A3BA`             |
| wall                     | `#F2EEE4`                         | `#0A1220`                         |
| in / out                 | `#FFFFFF` / `#E3EAF6`             | `#18263D` / `#1B3A6B`             |
| note / noteb / notet     | `#FFF6D6` / `#E9C46A` / `#0F1B2D` | `#3B3217` / `#E9C46A` / `#F5EBD7` |
| tick                     | `#1D6FD1`                         | `#6FB4F0`                         |
| badge / badget           | `#C9A24A` / `#0F1B2D`             | `#D4B062` / `#0A1220`             |
| btn / btnt               | `#0B2A5B` / `#FFFFFF`             | `#D4B062` / `#0A1220`             |
| link                     | `#1D4E9E`                         | `#E0C27A`                         |

Phone status bar, PWA theme colour, notification colour and the Android app splash use navy `#0B2A5B` (dark: `#0A1220`).

## Option B · Green and Gold

| Token                    | Light                             | Dark                              |
| ------------------------ | --------------------------------- | --------------------------------- |
| bg                       | `#FFFFFF`                         | `#111B21`                         |
| rail / railtext / railon | `#0B3D34` / `#CFE3DD` / `#D4AA6B` | `#000000` / `#AEBAC1` / `#E8C77E` |
| list / rowsel / line     | `#FFFFFF` / `#EEF6F3` / `#E6ECEA` | `#111B21` / `#2A3942` / `#222D34` |
| text / muted             | `#111B21` / `#5B6B67`             | `#E9EDEF` / `#8696A0`             |
| hd                       | `#F5F7F6`                         | `#202C33`                         |
| wall                     | `#F3EFE6`                         | `#0B141A`                         |
| in / out                 | `#FFFFFF` / `#D9FDD3`             | `#202C33` / `#005C4B`             |
| note / noteb / notet     | `#F5EBD7` / `#D4AA6B` / `#0B3D34` | `#3A2F17` / `#E8C77E` / `#F5EBD7` |
| tick                     | `#027EB5`                         | `#53BDEB`                         |
| badge / badget           | `#D4AA6B` / `#111B21`             | `#E8C77E` / `#111B21`             |
| btn / btnt               | `#008069` / `#FFFFFF`             | `#00A884` / `#111B21`             |
| warn                     | `#92400E`                         | `#FBBF24`                         |

## Option C · Emerald and Amber

| Token                    | Light                             | Dark                              |
| ------------------------ | --------------------------------- | --------------------------------- |
| bg                       | `#FFFFFF`                         | `#0B1310`                         |
| rail / railtext / railon | `#064E3B` / `#D1FAE5` / `#FBBF24` | `#03251C` / `#9CA3AF` / `#FBBF24` |
| list / rowsel / line     | `#FFFFFF` / `#ECFDF5` / `#E5E7EB` | `#0F1B17` / `#16302A` / `#1E2B27` |
| text / muted             | `#111827` / `#4B5563`             | `#E5E7EB` / `#9CA3AF`             |
| hd                       | `#FFFFFF`                         | `#0F1B17`                         |
| wall                     | `#F7F5EF`                         | `#0A1512`                         |
| in / out                 | `#FFFFFF` / `#DCFCE7`             | `#1A2622` / `#14532D`             |
| note / noteb / notet     | `#FEF3C7` / `#F59E0B` / `#1F2937` | `#3A2A0A` / `#FBBF24` / `#FEF3C7` |
| tick                     | `#047857`                         | `#34D399`                         |
| badge / badget           | `#F59E0B` / `#1F2937`             | `#FBBF24` / `#111827`             |
| btn / btnt               | `#047857` / `#FFFFFF`             | `#34D399` / `#111827`             |
| warn                     | `#92400E`                         | `#FBBF24`                         |

## Option D · Teal and Coral

| Token                    | Light                             | Dark                              |
| ------------------------ | --------------------------------- | --------------------------------- |
| bg                       | `#FFFFFF`                         | `#0B1416`                         |
| rail / railtext / railon | `#134E4A` / `#CCFBF1` / `#FF8A65` | `#061F1E` / `#9CA3AF` / `#FF8A65` |
| list / rowsel / line     | `#FFFFFF` / `#F0FDFA` / `#E5E7EB` | `#0F1C1E` / `#173133` / `#1D2D2F` |
| text / muted             | `#111827` / `#4B5563`             | `#E5E7EB` / `#9CA3AF`             |
| hd                       | `#FFFFFF`                         | `#0F1C1E`                         |
| wall                     | `#F2F5F4`                         | `#081113`                         |
| in / out                 | `#FFFFFF` / `#CCFBF1`             | `#182527` / `#134E4A`             |
| note / noteb / notet     | `#FFEDD5` / `#FB923C` / `#1F2937` | `#3A1F14` / `#FF8A65` / `#FFEDD5` |
| tick                     | `#0F766E`                         | `#5EEAD4`                         |
| badge / badget           | `#C2410C` / `#FFFFFF`             | `#FF8A65` / `#111827`             |
| btn / btnt               | `#0F766E` / `#FFFFFF`             | `#5EEAD4` / `#0B1416`             |
| warn                     | `#92400E`                         | `#FBBF24`                         |

## Contrast checks (WCAG 2.2, computed)

| Pair                                                                           | Ratio          |
| ------------------------------------------------------------------------------ | -------------- |
| A: white on `#008069` button                                                   | 4.89 ✅        |
| A: `#111B21` on `#D9FDD3` outbound                                             | 15.75 ✅       |
| A: `#111B21` on `#25D366` badge                                                | 8.80 ✅        |
| A: `#667781` muted on white                                                    | 4.65 ✅        |
| A dark: `#E9EDEF` on `#005C4B` outbound                                        | 6.77 ✅        |
| A dark: `#111B21` on `#00A884` button (white would fail at 3.03, so dark text) | 5.77 ✅        |
| A dark: `#8696A0` muted on `#111B21`                                           | 5.72 ✅        |
| B: `#0B3D34` on `#F5EBD7` note                                                 | 10.25 ✅       |
| B: `#111B21` on `#D4AA6B` badge                                                | 8.12 ✅        |
| C: white on `#047857` button                                                   | 5.48 ✅        |
| C: `#1F2937` on `#F59E0B` badge                                                | 6.83 ✅        |
| C dark: `#111827` on `#34D399`                                                 | 9.23 ✅        |
| D: white on `#0F766E` button                                                   | 5.47 ✅        |
| D: white on `#C2410C` badge (coral `#E4572E` would fail at 3.68)               | 5.18 ✅        |
| D dark: `#111827` on `#FF8A65`                                                 | 7.67 ✅        |
| Ticks (non-text, 3:1 needed): `#027EB5` on `#D9FDD3`, `#53BDEB` on `#005C4B`   | 4.07 / 3.74 ✅ |

## Semantic colours (all themes)

success `#166534` / dark `#4ADE80` · danger `#B91C1C` / dark `#F87171` · warning `#92400E` / dark `#FBBF24` · info `#1D4ED8` / dark `#60A5FA`. All ≥ 5:1 on their backgrounds.

## Type, space, shape

- **Fonts:** Inter (Latin, variable) + IBM Plex Sans Arabic; tabular numbers in tables and money.
- **Scale:** 12 / 14 / 16 / 18 / 20 / 24 / 30 / 36; chat body 14.5 px. User setting small / default / large.
- **Spacing:** 8-pt grid (4 allowed in dense rows).
- **Radii:** 4 inputs/chips · 8 buttons, cards, chat bubbles (tail corner 0) · 12 dialogs · full avatars.
- **Elevation:** 0 flat · 1 `0 1px 2px rgb(0 0 0 / .06)` · 2 `0 4px 12px rgb(0 0 0 / .08)` · 3 `0 12px 32px rgb(0 0 0 / .12)`; dark theme uses lighter surfaces instead of shadows.
- **Motion:** 120 / 200 / 320 ms, `cubic-bezier(0.2, 0, 0, 1)`; off under `prefers-reduced-motion`.

## Logo usage

Unchanged: white-bg logos in light themes, black-bg logos in dark themes, wide in headers/login/emails, square for rail/icons/avatars, PDFs always wide white-bg. Logos sit only on pure `#FFFFFF` or `#000000` because the PNGs have opaque backgrounds.
