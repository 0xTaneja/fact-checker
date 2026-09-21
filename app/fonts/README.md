# Workspace fonts

Inter Variable is the workspace interface and reading font. JetBrains Mono is
used sparingly for technical identifiers. Both are served locally; the browser
and production build do not fetch fonts from an external service. Other scripts
fall back to the system fonts in `app/globals.css`.

Inter was downloaded from its [official distribution](https://rsms.me/inter/)
on September 21, 2026. Its SIL Open Font License is bundled as `inter-OFL.txt`.
Source: https://github.com/rsms/inter

The earlier Newsreader and Instrument Sans files remain as unused design
assets. Those and JetBrains Mono were downloaded from the official Google
Fonts CSS service on September 21, 2026.
Original sources and the accompanying SIL Open Font Licenses:

- https://github.com/google/fonts/tree/main/ofl/newsreader
- https://github.com/google/fonts/tree/main/ofl/instrumentsans
- https://github.com/google/fonts/tree/main/ofl/jetbrainsmono
