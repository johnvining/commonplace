# App icon colors

Standard icon color palette for this app set. Every app icon uses
exactly these colors — no other colors, except antialiasing blends
of them at glyph edges.

Covers: Commonplace, Read Later, and Timer (iOS and Mac).

| Role | Light | Dark |
| --- | --- | --- |
| Background | `#fdf4e0` (253, 244, 224) | `#000000` (0, 0, 0) |
| Surface / interior | `#fffcf5` (255, 252, 245) | `#141414` (20, 20, 20) |
| Accent (only highlight) | `#1d4e79` (29, 78, 121) | `#5b9bd5` (91, 155, 213) |

Rules:

- The accent is the only highlight color. Do not add a second
  accent, a semantic color (red/green/amber), or a gradient.
- iOS icons ship both variants: the light icon and a dark
  (luminosity) icon using the dark column.
- Mac icons use the light variant; where a Mac catalog also
  carries a dark variant, that variant uses the dark column.
- Interior shapes sit on the surface color, outlined or drawn in
  the accent, on the background color.
- When generating or recoloring an icon master, sample the result
  and confirm the dominant colors are exactly the values above.

The glyphs will be redesigned later to be less ugly. These colors
are the standard and stay — a glyph redesign keeps this palette.
