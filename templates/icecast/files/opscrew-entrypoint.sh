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
  # The public port comes first: Icecast takes its own port, which a mount's `listenurl` names,
  # from the first <listen-socket> (src/cfgfile.c, `_parse_listen_socket`). The second one listens
  # on the loopback address only (doc/config_file: <bind-address> "limits this port to only listen
  # for connections from this address"), and is the one place `/admin/` answers (see <paths>).
  printf '  <listen-socket>\n'
  printf '    <port>8000</port>\n'
  printf '  </listen-socket>\n'
  printf '  <listen-socket>\n'
  printf '    <port>8001</port>\n'
  printf '    <bind-address>127.0.0.1</bind-address>\n'
  printf '  </listen-socket>\n'
  printf '  <http-headers>\n'
  printf '    <header type="cors" name="Access-Control-Allow-Origin" />\n'
  printf '    <header type="cors" name="Access-Control-Allow-Headers" />\n'
  printf '    <header type="cors" name="Access-Control-Expose-Headers" />\n'
  printf '  </http-headers>\n'
  # Each mountpoint of template.yaml's RadioSrv block, declared (the template's test keeps the two
  # the same). As a source connects, `source_init` sets the mount's `listenurl` to the server's
  # address without the mount; only `source_recheck_mounts`, for declared mounts only, writes the
  # full address back (src/source.c), and the radio agent reads a mount's path from it. <bitrate>
  # is the mount's `bitrate` in Icecast's status, which the agent reports (doc/config_file); it
  # replaces the encoder's own `ice-bitrate` or `icy-br` there (src/source.c, `source_apply_mount`),
  # so the reported bitrate is the template's, not the encoder's. Without it, an MP3 encoder that
  # sends no bitrate header leaves the mount without one, and the agent can't report it.
  printf '  <mount type="normal">\n'
  printf '    <mount-name>/radio.mp3</mount-name>\n'
  printf '    <bitrate>128</bitrate>\n'
  printf '  </mount>\n'
  printf '  <paths>\n'
  xml_escape "$BASE_DIR"; printf '    <basedir>%s</basedir>\n' "$XML_ESCAPED"
  xml_escape "$LOG_DIR"; printf '    <logdir>%s</logdir>\n' "$XML_ESCAPED"
  xml_escape "$BASE_DIR"; printf '    <webroot>%s/web</webroot>\n' "$XML_ESCAPED"
  xml_escape "$BASE_DIR"; printf '    <adminroot>%s/admin</adminroot>\n' "$XML_ESCAPED"
  xml_escape "$BASE_DIR"; printf '    <reportxmldb>%s/report-db.xml</reportxmldb>\n' "$XML_ESCAPED"
  # `/admin/` answers only on the loopback port. Icecast matches each request's path against the
  # <resource> entries in order, the first match winning, before it decides whether the request is
  # an admin command (src/connection_handle.c, `connection_handle_client`: `_handle_resources`,
  # then `_update_admin_command`). On the public port, `/admin/...` becomes a path of no file, so
  # it answers 404. The encoders' metadata update, `/admin/metadata` with the source password,
  # stays on the public port: an MP3 source sends its song titles there. SHOUTcast's
  # `/admin.cgi` (its metadata command, src/admin.c) is refused there too, so the public port
  # takes no admin password at all.
  printf '    <resource source="/admin.cgi" port="8000" destination="/opscrew-admin-refused/admin.cgi"/>\n'
  printf '    <resource source="/admin/metadata" port="8000"/>\n'
  printf '    <resource source="/admin/" prefixmatch="true" port="8000" destination="/opscrew-admin-refused/"/>\n'
  printf '    <alias source="/" destination="/status.xsl"/>\n'
  printf '  </paths>\n'
  # The error log goes to the container's output: a log file named `-` is standard error
  # (doc/config_file, "Logging Settings"; src/main.c, `_start_logging`). The access log stays in
  # its file in the kept folder, since it holds every listener's IP address. Level 2 is warnings:
  # at 3 (information), the error log also names each source's IP address and a dropped slow
  # listener's, and logs every request and listener, which would crowd out the warnings.
  printf '  <logging>\n'
  printf '    <accesslog>access.log</accesslog>\n'
  printf '    <errorlog>-</errorlog>\n'
  printf '    <loglevel>2</loglevel>\n'
  printf '  </logging>\n'
  printf '  <security>\n'
  printf '    <chroot>false</chroot>\n'
  printf '  </security>\n'
  printf '</icecast>\n'
} > "$CONF_PATH"

chmod 0600 "$CONF_PATH"
xmllint --noout "$CONF_PATH"
exec icecast -c "$CONF_PATH"
