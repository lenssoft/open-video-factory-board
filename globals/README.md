# globals/

Assets shared by every project. This folder is gitignored (except this file): it holds your own material.

- `personas/<slug>/` – recurring characters: `persona.yaml` (made by `npm run new-persona -- <slug>`) and the
  approved portrait that keyframes use as a reference image.
- `intros/`, `outros/` – reusable intro/outro clips, published here by mini projects with
  `publish_to: globals/intros` (or `outros`) in their `project.yaml`.
- `voices/` – voice recordings (5 to 50 seconds) for cloned voice clips (`music.voice`, audio.cpp server).
- `music-styles.yaml` (optional) – your own music style presets; same keys override
  `workflow-templates/music-styles.yaml`.
