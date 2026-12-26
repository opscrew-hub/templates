#!/bin/sh
# Finishes an upgrade that a stopped container left half done: the image starts one only while the
# files are still the old version's, and otherwise anyone who opens the site could start it. Does
# nothing on an up-to-date database.
exec php /var/www/html/occ upgrade --no-interaction
