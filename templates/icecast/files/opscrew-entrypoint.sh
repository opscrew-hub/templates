#!/bin/sh
# Renders Icecast 2.5.0's runtime XML configuration from environment variables into an ephemeral
# 0600 file (never written to the persistent volume or an editable file), validates it with
# xmllint, and execs Icecast. Never echoes secret values.
set -eu

if [ -z "${ICECAST_SOURCE_PASSWORD:-}" ]; then
  echo "error: ICECAST_SOURCE_PASSWORD must be set" >&2
  exit 1
fi
if [ -z "${ICECAST_RELAY_PASSWORD:-}" ]; then
  echo "error: ICECAST_RELAY_PASSWORD must be set" >&2
  exit 1
fi
if [ -z "${ICECAST_ADMIN_PASSWORD:-}" ]; then
  echo "error: ICECAST_ADMIN_PASSWORD must be set" >&2
  exit 1
fi

DATA_DIR="${ICECAST_DATA_DIR:-/var/lib/icecast}"
LOG_DIR="${DATA_DIR}/logs"
CONF_PATH="${TMPDIR:-/tmp}/icecast.xml"
BASE_DIR="${ICECAST_BASE_DIR:-/usr/local/share/icecast}"

HOSTNAME_VAL="${ICECAST_HOSTNAME:-localhost}"
LOCATION_VAL="${ICECAST_LOCATION:-Earth}"
ADMIN_EMAIL_VAL="${ICECAST_ADMIN_EMAIL:-icemaster@localhost}"
ADMIN_USER_VAL="${ICECAST_ADMIN_USER:-admin}"
MAX_CLIENTS_VAL="${ICECAST_MAX_CLIENTS:-250}"
MAX_SOURCES_VAL="${ICECAST_MAX_SOURCES:-2}"
PUBLIC_DIR_VAL="${ICECAST_PUBLIC_DIRECTORY:-false}"

case "$MAX_CLIENTS_VAL" in
  ''|*[!0-9]*)
    echo "error: ICECAST_MAX_CLIENTS must be a positive integer" >&2
    exit 1
    ;;
esac

case "$MAX_SOURCES_VAL" in
  ''|*[!0-9]*)
    echo "error: ICECAST_MAX_SOURCES must be a positive integer" >&2
    exit 1
    ;;
esac

# Pure POSIX parameter expansion: zero subprocesses so secrets never enter argv.
xml_replace() {
  _str=$1
  _pat=$2
  _rep=$3
  _res=""
  while :; do
    case "$_str" in
      *"$_pat"*)
        _res="${_res}${_str%%"$_pat"*}${_rep}"
        _str=${_str#*"$_pat"}
        ;;
      *)
        XML_ESCAPED="${_res}${_str}"
        return
        ;;
    esac
  done
}

xml_escape() {
  xml_replace "$1" '&' '&amp;'
  xml_replace "$XML_ESCAPED" '<' '&lt;'
  xml_replace "$XML_ESCAPED" '>' '&gt;'
  xml_replace "$XML_ESCAPED" '"' '&quot;'
  xml_replace "$XML_ESCAPED" "'" '&apos;'
}

mkdir -p "$LOG_DIR"
umask 077

{
  printf '<?xml version="1.0"?>\n'
  printf '<icecast>\n'
  xml_escape "$LOCATION_VAL"; printf '  <location>%s</location>\n' "$XML_ESCAPED"
  xml_escape "$ADMIN_EMAIL_VAL"; printf '  <admin>%s</admin>\n' "$XML_ESCAPED"
  xml_escape "$HOSTNAME_VAL"; printf '  <hostname>%s</hostname>\n' "$XML_ESCAPED"
  printf '  <limits>\n'
  printf '    <clients>%s</clients>\n' "$MAX_CLIENTS_VAL"
  printf '    <sources>%s</sources>\n' "$MAX_SOURCES_VAL"
  printf '    <queue-size>524288</queue-size>\n'
  printf '    <client-timeout>30</client-timeout>\n'
  printf '    <header-timeout>15</header-timeout>\n'
  printf '    <source-timeout>10</source-timeout>\n'
  printf '    <burst-size>65535</burst-size>\n'
  printf '  </limits>\n'
  printf '  <authentication>\n'
  xml_escape "$ICECAST_SOURCE_PASSWORD"; printf '    <source-password>%s</source-password>\n' "$XML_ESCAPED"
  xml_escape "$ICECAST_RELAY_PASSWORD"; printf '    <relay-password>%s</relay-password>\n' "$XML_ESCAPED"
  xml_escape "$ADMIN_USER_VAL"; printf '    <admin-user>%s</admin-user>\n' "$XML_ESCAPED"
  xml_escape "$ICECAST_ADMIN_PASSWORD"; printf '    <admin-password>%s</admin-password>\n' "$XML_ESCAPED"
  printf '  </authentication>\n'
  if [ "$PUBLIC_DIR_VAL" = "true" ]; then
    printf '  <yp-directory url="https://dir.xiph.org/cgi-bin/yp-cgi">\n'
    printf '    <option name="timeout" value="15" />\n'
    printf '  </yp-directory>\n'
  fi
  printf '  <listen-socket>\n'
  printf '    <port>8000</port>\n'
  printf '  </listen-socket>\n'
  printf '  <http-headers>\n'
  printf '    <header type="cors" name="Access-Control-Allow-Origin" />\n'
  printf '    <header type="cors" name="Access-Control-Allow-Headers" />\n'
  printf '    <header type="cors" name="Access-Control-Expose-Headers" />\n'
  printf '  </http-headers>\n'
  printf '  <paths>\n'
  xml_escape "$BASE_DIR"; printf '    <basedir>%s</basedir>\n' "$XML_ESCAPED"
  xml_escape "$LOG_DIR"; printf '    <logdir>%s</logdir>\n' "$XML_ESCAPED"
  xml_escape "$BASE_DIR"; printf '    <webroot>%s/web</webroot>\n' "$XML_ESCAPED"
  xml_escape "$BASE_DIR"; printf '    <adminroot>%s/admin</adminroot>\n' "$XML_ESCAPED"
  xml_escape "$BASE_DIR"; printf '    <reportxmldb>%s/report-db.xml</reportxmldb>\n' "$XML_ESCAPED"
  printf '    <alias source="/" destination="/status.xsl"/>\n'
  printf '  </paths>\n'
  printf '  <logging>\n'
  printf '    <accesslog>access.log</accesslog>\n'
  printf '    <errorlog>error.log</errorlog>\n'
  printf '    <loglevel>3</loglevel>\n'
  printf '  </logging>\n'
  printf '  <security>\n'
  printf '    <chroot>false</chroot>\n'
  printf '  </security>\n'
  printf '</icecast>\n'
} > "$CONF_PATH"

chmod 0600 "$CONF_PATH"
xmllint --noout "$CONF_PATH"
exec icecast -c "$CONF_PATH"
