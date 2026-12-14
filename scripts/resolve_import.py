#!/usr/bin/env python3
"""Import a generated FCPXML timeline into a running DaVinci Resolve (needs
Preferences → System → General → External scripting using: Local).

  python3 scripts/resolve_import.py <project-slug> "<Resolve project name>"
"""
import os
import sys

APP = "/Applications/DaVinci Resolve.app"
os.environ.setdefault("RESOLVE_SCRIPT_API", f"{APP}/Contents/Resources/Developer/Scripting")
os.environ.setdefault("RESOLVE_SCRIPT_LIB", f"{APP}/Contents/Libraries/Fusion/fusionscript.so")
sys.path.append(f"{APP}/Contents/Resources/Developer/Scripting/Modules")

import DaVinciResolveScript as dvr  # noqa: E402

root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
slug = sys.argv[1]
name = sys.argv[2] if len(sys.argv) > 2 else slug
fcpxml = os.path.join(root, "projects", slug, "edit", f"{slug}.fcpxml")

resolve = dvr.scriptapp("Resolve")
if not resolve:
    sys.exit("NO_CONNECTION: enable Preferences → System → General → External scripting using: Local, then retry")

pm = resolve.GetProjectManager()
project = pm.LoadProject(name) or pm.CreateProject(name)
if not project:
    sys.exit(f"Could not create or load Resolve project {name!r}")

# Timeline settings must be set before the first timeline exists in the project.
for k, v in {"timelineResolutionWidth": "1920", "timelineResolutionHeight": "1080",
             "timelineFrameRate": "24", "timelinePlaybackFrameRate": "24"}.items():
    project.SetSetting(k, v)

mp = project.GetMediaPool()
tl_name = f"{slug} v{project.GetTimelineCount() + 1}"
tl = mp.ImportTimelineFromFile(fcpxml, {"timelineName": tl_name, "importSourceClips": True})
if not tl:
    sys.exit("ImportTimelineFromFile failed")
project.SetCurrentTimeline(tl)

print(f"project: {project.GetName()}  timeline: {tl.GetName()}  "
      f"{tl.GetSetting('timelineResolutionWidth')}x{tl.GetSetting('timelineResolutionHeight')} @ {tl.GetSetting('timelineFrameRate')}")
print(f"frames: {tl.GetStartFrame()}..{tl.GetEndFrame()}")
for kind in ("video", "audio"):
    for i in range(1, tl.GetTrackCount(kind) + 1):
        items = tl.GetItemListInTrack(kind, i) or []
        print(f"{kind} {i}: {len(items)} items: " + ", ".join(it.GetName()[:22] for it in items[:18]))
markers = tl.GetMarkers() or {}
print(f"markers on timeline: {len(markers)}")
