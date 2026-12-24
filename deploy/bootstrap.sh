#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

CODEX_VERSION="${CODEX_VERSION:-0.177.1}"
SHEPHERD_HUB_URL="${SHEPHERD_HUB_URL:-}"
SHEPHERD_REPO_URL="${SHEPHERD_REPO_URL:-https://github.com/triloy8/shepherd.git}"
SHEPHERD_PROJECT_DIR="${SHEPHERD_PROJECT_DIR:-${HOME}/shepherd}"
SHEPHERD_SKILLS_REPO="${SHEPHERD_SKILLS_REPO:-triloy8/shepherd-skills}"
SHEPHERD_SKILLS_DIR="${SHEPHERD_SKILLS_DIR:-${HOME}/.agents/skills}"
SHEPHERD_DEVICE_NAME="${SHEPHERD_DEVICE_NAME:-}"
TAILSCALE_AUTHKEY="${TAILSCALE_AUTHKEY:-}"

CHROOT_MODE="auto"
START_SERVICE=true
FORCE_AUTH=false

usage() {
  cat <<'EOF'
Usage: bootstrap.sh [options]

Options:
  --name <name>          Fleet device name (e.g. phone2 -> shepherd-phone2)
  --hub <url>            Provisioning hub URL (e.g. http://100.x.y.z:8789)
  --authkey <key>        Untagged personal Tailscale auth key (no --ssh)
  --dir <path>           Shepherd checkout path (default: ~/shepherd)
  --repo <url>           Shepherd git repository URL
  --skills-repo <repo>   Shared skills GitHub repo (default: triloy8/shepherd-skills)
  --chroot               Force userspace Tailscale daemon (deploy/tailscale.sh)
  --system-tailscale     Force system tailscaled
  --force-auth           Overwrite existing local auth files from hub bundle
  --no-start             Install and configure without starting service:run
  -h, --help             Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --name=*) SHEPHERD_DEVICE_NAME="${1#*=}" ;;
    --name) shift; SHEPHERD_DEVICE_NAME="${1:-}" ;;
    --hub=*) SHEPHERD_HUB_URL="${1#*=}" ;;
    --hub) shift; SHEPHERD_HUB_URL="${1:-}" ;;
    --authkey=*) TAILSCALE_AUTHKEY="${1#*=}" ;;
    --authkey) shift; TAILSCALE_AUTHKEY="${1:-}" ;;
    --dir=*) SHEPHERD_PROJECT_DIR="${1#*=}" ;;
    --dir) shift; SHEPHERD_PROJECT_DIR="${1:-}" ;;
    --repo=*) SHEPHERD_REPO_URL="${1#*=}" ;;
    --repo) shift; SHEPHERD_REPO_URL="${1:-}" ;;
    --skills-repo=*) SHEPHERD_SKILLS_REPO="${1#*=}" ;;
    --skills-repo) shift; SHEPHERD_SKILLS_REPO="${1:-}" ;;
    --chroot) CHROOT_MODE="chroot" ;;
    --system-tailscale) CHROOT_MODE="system" ;;
    --force-auth) FORCE_AUTH=true ;;
    --no-start) START_SERVICE=false ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

if [[ "${EUID}" -eq 0 ]]; then
  echo "Run bootstrap.sh as your normal Linux user, not root." >&2
  exit 1
fi

is_chroot() {
  if [[ "${CHROOT_MODE}" == "chroot" ]]; then return 0; fi
  if [[ "${CHROOT_MODE}" == "system" ]]; then return 1; fi
  # Systemd is PID 1 on standard Linux hosts; chroots typically do not have /run/systemd/system.
  [[ ! -d /run/systemd/system ]]
}

normalize_hostname() {
  local raw="${1,,}"
  if [[ -z "${raw}" ]]; then
    echo ""
    return 0
  fi
  if [[ "${raw}" == shepherd-* || "${raw}" == "shepherd-host" ]]; then
    echo "${raw}"
  else
    echo "shepherd-${raw}"
  fi
}

install_packages() {
  local missing=()
  for cmd in curl git gh tmux unzip flock; do
    if ! command -v "${cmd}" >/dev/null 2>&1; then
      missing+=("${cmd}")
    fi
  done
  if [[ ${#missing[@]} -eq 0 ]]; then
    return 0
  fi
  if command -v apt-get >/dev/null 2>&1 && command -v sudo >/dev/null 2>&1; then
    echo "Installing base packages via apt-get..."
    sudo apt-get update
    sudo apt-get install -y ca-certificates curl git gh tmux unzip util-linux
  else
    echo "Missing required tools (${missing[*]}) and apt-get/sudo unavailable. Install them and rerun." >&2
    exit 1
  fi
}

install_bun_and_codex() {
  if ! command -v bun >/dev/null 2>&1; then
    curl -fsSL https://bun.sh/install | bash
  fi
  export BUN_INSTALL="${BUN_INSTALL:-${HOME}/.bun}"
  export PATH="${BUN_INSTALL}/bin:${PATH}"
  if ! command -v bun >/dev/null 2>&1; then
    echo "Bun installation completed but bun is not available at ${BUN_INSTALL}/bin" >&2
    exit 1
  fi

  echo "Installing pinned Codex CLI ${CODEX_VERSION}..."
  bun add --global "@openai/codex@${CODEX_VERSION}"
  local codex_bin
  codex_bin="$(bun pm bin --global)/codex"
  if [[ "$("${codex_bin}" --version)" != "codex-cli ${CODEX_VERSION}" ]]; then
    echo "Codex installation did not provide requested version ${CODEX_VERSION}" >&2
    exit 1
  fi
}

prepare_checkout() {
  if [[ -d "${SHEPHERD_PROJECT_DIR}/.git" ]]; then
    echo "Updating existing Shepherd checkout at ${SHEPHERD_PROJECT_DIR}..."
    if [[ -z "$(git -C "${SHEPHERD_PROJECT_DIR}" status --porcelain)" ]]; then
      git -C "${SHEPHERD_PROJECT_DIR}" pull --ff-only || true
    else
      echo "Checkout has local changes; skipping git pull."
    fi
  else
    echo "Cloning Shepherd into ${SHEPHERD_PROJECT_DIR}..."
    mkdir -p "$(dirname -- "${SHEPHERD_PROJECT_DIR}")"
    git clone "${SHEPHERD_REPO_URL}" "${SHEPHERD_PROJECT_DIR}"
  fi
  cd "${SHEPHERD_PROJECT_DIR}"
  bun install --frozen-lockfile
}

setup_tailscale() {
  local hostname
  hostname="$(normalize_hostname "${SHEPHERD_DEVICE_NAME}")"

  if is_chroot; then
    local ts_script="${SHEPHERD_PROJECT_DIR}/deploy/tailscale.sh"
    if [[ ! -f "${HOME}/.local/state/tailscale/enabled" ]]; then
      "${ts_script}" install
    fi
    "${ts_script}" start
    if [[ -n "${TAILSCALE_AUTHKEY}" || -n "${hostname}" ]]; then
      local -a login_args=(login)
      [[ -n "${hostname}" ]] && login_args+=("--hostname=${hostname}")
      [[ -n "${TAILSCALE_AUTHKEY}" ]] && login_args+=("--authkey=${TAILSCALE_AUTHKEY}")
      "${ts_script}" "${login_args[@]}"
    fi
  else
    if ! command -v tailscale >/dev/null 2>&1; then
      echo "Installing Tailscale..."
      curl -fsSL https://tailscale.com/install.sh | sh
    fi
    if [[ -n "${TAILSCALE_AUTHKEY}" || -n "${hostname}" ]]; then
      local -a up_args=(sudo tailscale up)
      [[ -n "${hostname}" ]] && up_args+=("--hostname=${hostname}")
      [[ -n "${TAILSCALE_AUTHKEY}" ]] && up_args+=("--authkey=${TAILSCALE_AUTHKEY}")
      "${up_args[@]}"
    fi
  fi
}

BUNDLE_SKILLS_LOCAL_ENV=""

sync_from_hub() {
  if [[ -z "${SHEPHERD_HUB_URL}" ]]; then
    if [[ ! -f "${SHEPHERD_PROJECT_DIR}/envs/common.env" ]]; then
      cp "${SHEPHERD_PROJECT_DIR}/envs/common.env.example" "${SHEPHERD_PROJECT_DIR}/envs/common.env"
      chmod 600 "${SHEPHERD_PROJECT_DIR}/envs/common.env"
    fi
    return 0
  fi

  echo "Pulling predefined configuration bundle from ${SHEPHERD_HUB_URL}..."
  local tmp_bundle
  tmp_bundle="$(mktemp)"
  trap 'rm -f -- "${tmp_bundle:-}"' RETURN
  curl -fsSL "${SHEPHERD_HUB_URL%/}/bundle" -o "${tmp_bundle}"

  local tmp_skills_env
  tmp_skills_env="$(mktemp)"

  SHEPHERD_BUNDLE_FILE="${tmp_bundle}" \
  SHEPHERD_PROJECT_DIR="${SHEPHERD_PROJECT_DIR}" \
  SHEPHERD_FORCE_AUTH="${FORCE_AUTH}" \
  SHEPHERD_SKILLS_ENV_OUT="${tmp_skills_env}" \
  bun -e '
    import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
    import { dirname, join } from "node:path";

    const home = process.env.HOME!;
    const project = process.env.SHEPHERD_PROJECT_DIR!;
    const forceAuth = process.env.SHEPHERD_FORCE_AUTH === "true";
    const bundle = JSON.parse(readFileSync(process.env.SHEPHERD_BUNDLE_FILE!, "utf8"));

    if (typeof bundle.commonEnv === "string") {
      const dest = join(project, "envs", "common.env");
      mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
      writeFileSync(dest, bundle.commonEnv, { mode: 0o600 });
      console.log("Synced envs/common.env");
    }

    if (bundle.files && typeof bundle.files === "object") {
      for (const [relPath, content] of Object.entries(bundle.files)) {
        if (typeof content !== "string" || relPath.startsWith("/") || relPath.includes("..")) continue;
        const dest = join(home, relPath);
        if (!forceAuth && existsSync(dest)) {
          console.log(`Preserving existing ~/${relPath} (use --force-auth to overwrite)`);
          continue;
        }
        mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
        writeFileSync(dest, content, { mode: 0o600 });
        console.log(`Synced ~/${relPath}`);
      }
    }

    if (typeof bundle.skillsLocalEnv === "string") {
      writeFileSync(process.env.SHEPHERD_SKILLS_ENV_OUT!, bundle.skillsLocalEnv, { mode: 0o600 });
    }
  '

  if [[ -s "${tmp_skills_env}" ]]; then
    BUNDLE_SKILLS_LOCAL_ENV="${tmp_skills_env}"
  else
    rm -f -- "${tmp_skills_env}"
  fi

  if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
    gh auth setup-git >/dev/null 2>&1 || true
  fi
}

link_claude_skills() {
  local shared_skills_target claude_config_root claude_skills_path
  shared_skills_target="$(realpath -- "${SHEPHERD_SKILLS_DIR}")"
  claude_config_root="${CLAUDE_CONFIG_DIR:-${HOME}/.claude}"
  claude_skills_path="${claude_config_root}/skills"

  if [[ ! -L "${claude_skills_path}" ]]; then
    local claude_skills_absolute
    claude_skills_absolute="$(realpath -m -- "${claude_skills_path}")"
    if [[ "${claude_skills_absolute}" == "${shared_skills_target}" ]]; then
      echo "Warning: Claude skills path coincides with shared skills directory; skipping link." >&2
      return 0
    fi
  fi

  if [[ -L "${claude_skills_path}" ]]; then
    local existing_target
    existing_target="$(realpath -- "${claude_skills_path}" 2>/dev/null || true)"
    if [[ "${existing_target}" != "${shared_skills_target}" ]]; then
      echo "Warning: ${claude_skills_path} points elsewhere (${existing_target:-broken}); preserving it." >&2
      return 0
    fi
  elif [[ -e "${claude_skills_path}" ]]; then
    if [[ ! -d "${claude_skills_path}" ]]; then
      echo "Warning: ${claude_skills_path} is not a directory; preserving it." >&2
      return 0
    fi
    shopt -s nullglob dotglob
    local entry entry_name dest
    for entry in "${claude_skills_path}"/*; do
      entry_name="${entry##*/}"
      case "${entry_name}" in
        synced|.trash) ;;
        *)
          echo "Warning: unrelated Claude skills exist in ${claude_skills_path}; preserving them." >&2
          shopt -u nullglob dotglob
          return 0
          ;;
      esac
      dest="${shared_skills_target}/${entry_name}"
      if [[ -e "${dest}" || -L "${dest}" ]]; then
        echo "Warning: ${dest} already exists; preserving ${claude_skills_path}." >&2
        shopt -u nullglob dotglob
        return 0
      fi
    done
    for entry in "${claude_skills_path}"/*; do
      mv -T -n -- "${entry}" "${shared_skills_target}/${entry##*/}"
    done
    shopt -u nullglob dotglob
    rmdir -- "${claude_skills_path}"
  fi

  if [[ ! -L "${claude_skills_path}" ]]; then
    mkdir -p -- "${claude_config_root}"
    ln -sT -- "${shared_skills_target}" "${claude_skills_path}"
  fi

  local skills_checkout_root skills_exclude_path exclusion
  skills_checkout_root="$(git -C "${shared_skills_target}" rev-parse --show-toplevel 2>/dev/null || true)"
  if [[ "${skills_checkout_root}" == "${shared_skills_target}" ]]; then
    skills_exclude_path="$(git -C "${shared_skills_target}" rev-parse --path-format=absolute --git-path info/exclude)"
    mkdir -p -- "$(dirname -- "${skills_exclude_path}")"
    touch -- "${skills_exclude_path}"
    for exclusion in /synced/ /.trash/; do
      if ! grep -q -F -x -- "${exclusion}" "${skills_exclude_path}"; then
        printf '\n%s\n' "${exclusion}" >> "${skills_exclude_path}"
      fi
    done
  fi
}

link_antigravity_skills() {
  local shared_skills_target agy_config_root agy_skills_path
  shared_skills_target="$(realpath -- "${SHEPHERD_SKILLS_DIR}")"
  agy_config_root="${HOME}/.gemini/config"
  agy_skills_path="${agy_config_root}/skills"

  if [[ -L "${agy_skills_path}" ]]; then
    local existing_target
    existing_target="$(realpath -- "${agy_skills_path}" 2>/dev/null || true)"
    if [[ "${existing_target}" != "${shared_skills_target}" ]]; then
      echo "Warning: ${agy_skills_path} points elsewhere (${existing_target:-broken}); preserving it." >&2
      return 0
    fi
  elif [[ -e "${agy_skills_path}" ]]; then
    if [[ ! -d "${agy_skills_path}" ]] || ! rmdir -- "${agy_skills_path}" 2>/dev/null; then
      echo "Warning: unrelated Antigravity skills exist in ${agy_skills_path}; preserving them." >&2
      return 0
    fi
  fi

  if [[ ! -L "${agy_skills_path}" ]]; then
    mkdir -p -- "${agy_config_root}"
    ln -sT -- "${shared_skills_target}" "${agy_skills_path}"
  fi
}

install_shared_skills() {
  if [[ ! -d "${SHEPHERD_SKILLS_DIR}" ]]; then
    echo "Cloning shared skills (${SHEPHERD_SKILLS_REPO}) into ${SHEPHERD_SKILLS_DIR}..."
    mkdir -p -- "$(dirname -- "${SHEPHERD_SKILLS_DIR}")"
    if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
      gh repo clone "${SHEPHERD_SKILLS_REPO}" "${SHEPHERD_SKILLS_DIR}"
    else
      git clone "https://github.com/${SHEPHERD_SKILLS_REPO}.git" "${SHEPHERD_SKILLS_DIR}"
    fi
  else
    echo "Shared skills directory already exists at ${SHEPHERD_SKILLS_DIR}; preserving it."
  fi

  local github_local_env="${SHEPHERD_SKILLS_DIR}/github/local.env"
  if [[ -n "${BUNDLE_SKILLS_LOCAL_ENV}" && -f "${BUNDLE_SKILLS_LOCAL_ENV}" ]]; then
    mkdir -p -- "$(dirname -- "${github_local_env}")"
    cp -- "${BUNDLE_SKILLS_LOCAL_ENV}" "${github_local_env}"
    chmod 600 "${github_local_env}"
    rm -f -- "${BUNDLE_SKILLS_LOCAL_ENV}"
    echo "Synced ~/.agents/skills/github/local.env"
  elif [[ ! -f "${github_local_env}" && -f "${SHEPHERD_SKILLS_DIR}/github/local.env.example" ]]; then
    cp "${SHEPHERD_SKILLS_DIR}/github/local.env.example" "${github_local_env}"
    chmod 600 "${github_local_env}"
  fi

  link_claude_skills
  link_antigravity_skills
}

link_rule_file() {
  local src="$1"
  local dest="$2"
  local src_target
  src_target="$(realpath -- "${src}")"

  if [[ -L "${dest}" ]]; then
    local existing_target
    existing_target="$(realpath -- "${dest}" 2>/dev/null || true)"
    if [[ "${existing_target}" == "${src_target}" ]]; then
      return 0
    fi
    echo "Warning: ${dest} points elsewhere (${existing_target:-broken}); preserving it." >&2
    return 0
  elif [[ -f "${dest}" ]]; then
    if cmp -s -- "${src_target}" "${dest}"; then
      rm -f -- "${dest}"
    else
      echo "Warning: ${dest} differs from ${src_target}; preserving it." >&2
      return 0
    fi
  elif [[ -e "${dest}" ]]; then
    echo "Warning: ${dest} exists and is not a regular file; preserving it." >&2
    return 0
  fi

  mkdir -p -- "$(dirname -- "${dest}")"
  ln -sT -- "${src_target}" "${dest}"
}

link_provider_rules() {
  local rules_root="${SHEPHERD_PROJECT_DIR}/deploy/rules"
  if [[ ! -d "${rules_root}" ]]; then
    return 0
  fi

  local agy_rules_src="${rules_root}/antigravity"
  local agy_rules_dest="${HOME}/.gemini/config/rules"
  if [[ -d "${agy_rules_src}" ]]; then
    shopt -s nullglob
    local rule_file
    for rule_file in "${agy_rules_src}"/*.md; do
      link_rule_file "${rule_file}" "${agy_rules_dest}/$(basename -- "${rule_file}")"
    done
    shopt -u nullglob
  fi

  local codex_agents_src="${rules_root}/codex/AGENTS.md"
  local codex_home="${CODEX_HOME:-${HOME}/.codex}"
  if [[ -f "${codex_agents_src}" ]]; then
    link_rule_file "${codex_agents_src}" "${codex_home}/AGENTS.md"
  fi
}

print_login_checklist() {
  echo
  echo "Provisioning complete."
  local pending=()
  if command -v gh >/dev/null 2>&1 && ! gh auth status >/dev/null 2>&1; then
    pending+=("gh auth login")
  fi
  if command -v codex >/dev/null 2>&1 && ! codex login status >/dev/null 2>&1; then
    pending+=("codex login --device-auth")
  fi
  if command -v agy >/dev/null 2>&1 && ! agy usage --json >/dev/null 2>&1; then
    pending+=("agy acp --login")
  fi
  if [[ ${#pending[@]} -gt 0 ]]; then
    echo "Remaining manual subscription logins (if used on this device):"
    for item in "${pending[@]}"; do
      echo "  ${item}"
    done
  else
    echo "All detected CLI accounts are signed in."
  fi
}

install_packages
install_bun_and_codex
prepare_checkout
setup_tailscale
sync_from_hub
install_shared_skills
link_provider_rules

if [[ "${START_SERVICE}" = true ]]; then
  cd "${SHEPHERD_PROJECT_DIR}"
  bun run service:run
fi

print_login_checklist
