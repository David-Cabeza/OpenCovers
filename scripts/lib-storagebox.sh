# shellcheck shell=bash
# The rclone remote for a Hetzner Storage Box, shared by backup-setup.sh (server) and drill-box.sh (drill machine).
# Each machine gets a key of its own, made on that machine, so the box can drop one without touching the other.

# The ED25519 host key that docs.hetzner.com publishes for Storage Box hosts (Storage Box > General > SSH host keys).
HETZNER_BOX_FINGERPRINT="SHA256:XqONwb1S0zuj5A1CDxpOSuD2hnAArV1A3wKY7Z3sdgM"

# box_config DIR USER HOST PORT: writes DIR/rclone.conf, DIR/known_hosts and, the first time, DIR/storagebox(.pub).
# BOX_FINGERPRINT replaces the published host key, for another SFTP server.
box_config() {
  local dir=$1 user=$2 host=$3 port=$4 scanned found want=${BOX_FINGERPRINT:-$HETZNER_BOX_FINGERPRINT}

  install -d -m 700 "$dir"
  [ -f "$dir/storagebox" ] || ssh-keygen -q -t ed25519 -N '' -C opencovers -f "$dir/storagebox"

  scanned=$(ssh-keyscan -p "$port" -t ed25519 "$host" 2> /dev/null) && [ -n "$scanned" ] || {
    echo "ERROR: $host no responde en el puerto $port. En Hetzner, activa «SSH Support» y «External Reachability»" >&2
    return 1
  }
  found=$(ssh-keygen -l -f - <<< "$scanned" | awk '{ print $2 }')
  [ "$found" = "$want" ] || {
    echo "ERROR: la huella de $host no es la publicada. Esperada $want, recibida $found. No sigas" >&2
    return 1
  }
  printf '%s\n' "$scanned" > "$dir/known_hosts"

  cat > "$dir/rclone.conf" <<CONF
[storagebox]
type = sftp
host = $host
port = $port
user = $user
key_file = $dir/storagebox
known_hosts_file = $dir/known_hosts
shell_type = none
disable_hashcheck = true
CONF
  chmod 600 "$dir/rclone.conf" "$dir/known_hosts"
}

# How to let this machine's key into the box. install-ssh-key asks for the box password and keeps the keys already there.
box_key_help() {
  local dir=$1 user=$2 host=$3 port=$4
  cat <<TXT
Autoriza la llave de este ordenador en la Storage Box. Copia esta línea entera (pide la contraseña de la Storage Box):

  sudo sh -c 'ssh -p $port -o UserKnownHostsFile=$dir/known_hosts $user@$host install-ssh-key < $dir/storagebox.pub'
TXT
}
