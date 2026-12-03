# mailcow's nginx image, pinned by its index digest: the web front of mailcow's stack. It doesn't
# run mailcow on its own; the stack's other images are listed in template.yaml, and generation
# reports them (G6) with the mail ports (G3) and the kept folders (G4).
FROM {{image:app}}
# The template's workdir: the core reads the app's folder, which the kept folders are relative
# to, from the last stage's WORKDIR.
WORKDIR /
