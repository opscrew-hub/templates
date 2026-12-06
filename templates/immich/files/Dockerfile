# Immich's `immich-server` image, pinned by its multi-arch OCI index digest: the web and API front
# of Immich's stack. It doesn't run Immich on its own; the stack's other images (`machine-learning`,
# `valkey` and VectorChord `database`) are listed in template.yaml, and generation reports them
# (G6) with the three kept folders (G4).
FROM {{image:app}}

# The template's workdir: the core reads the app's folder, which the kept folders are relative to,
# from the last stage's WORKDIR.
WORKDIR /
