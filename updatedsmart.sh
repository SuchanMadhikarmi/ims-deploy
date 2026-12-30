#!/usr/bin/env bash
# ==============================================================================
#   IMS Software — Production Deployment Script
#   Handles: frontend + backend git deploy, load balancing, index.html fix,
#            nginx + backend service restart
# ==============================================================================

# ---------------------------------------------------------------------------- #
#  STRICT MODE
# ---------------------------------------------------------------------------- #
set -uo pipefail

# ---------------------------------------------------------------------------- #
#  COLORS & FORMATTING
# ---------------------------------------------------------------------------- #
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
MAGENTA='\033[0;35m'
BOLD='\033[1m'
WHITE='\033[0;37m'
NC='\033[0m\033[97m'

# ---------------------------------------------------------------------------- #
#  CONFIGURATION — edit these if paths ever change
# ---------------------------------------------------------------------------- #
BACKEND_BASE="$HOME"
FRONTEND_BASE="/var/www/html"

# How many seconds to show the full systemctl status of each restarted service
STATUS_VIEW_SECONDS=5

# Frontends that need the index.html base-href preserve → rm → pull → restore
SPECIAL_INDEX_FRONTENDS=("WEBACCOUNTVARIANTQAFRONT" "WEBACCOUNTREDIRECTFRONT")

# Backends that have a load-balance sibling that must also be pulled
# Format: "PRIMARY_FOLDER:LB_SIBLING_FOLDER"
LB_BACKEND_PAIRS=(
  "WEBPOSVARIANTQA:WEBPOSLOADONE"
  "WEBACCOUNTVARIANTQA:WEBACCOUNTLOADONE"
)

# ---------------------------------------------------------------------------- #
#  SITE TABLE — used by Smart Deploy (mode 4)
#  Maps a domain + branch keyword → backend folder, backend service,
#  frontend folder, LB sibling folder, LB sibling service.
#  Format: "DOMAIN|BRANCH_MATCH|BACKEND_FOLDER|BACKEND_SERVICE|FRONTEND_FOLDER|LB_FOLDER|LB_SERVICE"
#  - BRANCH_MATCH: case-insensitive substring matched against the backend branch.
#    Empty = default for this domain. First keyword match wins.
#  - Use empty field "||" for entries that don't apply.
# ---------------------------------------------------------------------------- #
SITES=(
  "variantqa.himshang.com.np||WEBPOSVARIANTQA|WEBPOSVARIANTQA.service|WEBPOSVARIANTQAFRONT|WEBPOSLOADONE|WEBPOSLOADONE.service"
  "variantqa.himshang.com.np|account|WEBACCOUNTVARIANTQA|WEBACCOUNTVARIANTQA.service|WEBACCOUNTVARIANTQAFRONT|WEBACCOUNTLOADONE|WEBACCOUNTLOADONE.service"
  "webredirect.himshang.com.np||WEBPOSREDIRECT|WEBPOS-REDIRECT.service|WEBPOSREDIRECTFRONT||"
  "webredirect.himshang.com.np|account|WEBACCOUNTREDIRECT|WEBACCOUNT-REDIRECT.service|WEBACCOUNTREDIRECTFRONT||"
)

DEPLOY_START=$(date '+%Y-%m-%d %H:%M:%S')

# ---------------------------------------------------------------------------- #
#  PRINT HELPERS
# ---------------------------------------------------------------------------- #
print_header() {
  clear
  echo ""
  echo -e "${BOLD}${BLUE}  ╔══════════════════════════════════════════════════════════╗${NC}"
  echo -e "${BOLD}${BLUE}  ║       IMS Software  —  Deployment Script                 ║${NC}"
  echo -e "${BOLD}${BLUE}  ║       $DEPLOY_START                            ║${NC}"
  echo -e "${BOLD}${BLUE}  ╚══════════════════════════════════════════════════════════╝${NC}"
  echo ""
}

print_section() {
  echo ""
  echo -e "${BOLD}${CYAN}  ┌──────────────────────────────────────────────────────────┐${NC}"
  echo -e "${BOLD}${CYAN}  │  $1${NC}"
  echo -e "${BOLD}${CYAN}  └──────────────────────────────────────────────────────────┘${NC}"
}

print_step()    { echo -e "  ${BLUE}▶${NC}  $*"; }
print_success() { echo -e "  ${GREEN}✔${NC}  ${GREEN}$*${NC}"; }
print_warning() { echo -e "  ${YELLOW}⚠${NC}  ${YELLOW}$*${NC}"; }
print_error()   { echo -e "  ${RED}✘${NC}  ${RED}$*${NC}" >&2; }
print_info()    { echo -e "  ${WHITE}ℹ  $*${NC}"; }
print_blank()   { echo ""; }

# ---------------------------------------------------------------------------- #
#  PROMPT HELPER — loops until non-empty input
# ---------------------------------------------------------------------------- #
prompt_required() {
  # Usage: prompt_required "Label" VARNAME [default_value]
  local label="$1"
  local var_name="$2"
  local default="${3:-}"
  local value=""

  while [[ -z "$value" ]]; do
    if [[ -n "$default" ]]; then
      echo -en "  ${BOLD}${YELLOW}?${NC}  ${BOLD}${label}${NC} ${WHITE}[Enter = '$default']${NC}: "
    else
      echo -en "  ${BOLD}${YELLOW}?${NC}  ${BOLD}${label}${NC}: "
    fi
    read -r value
    value="${value:-$default}"
    if [[ -z "$value" ]]; then
      print_error "This field is required."
    fi
  done

  # Safe variable assignment
  printf -v "$var_name" '%s' "$value"
}

prompt_optional() {
  # Usage: prompt_optional "Label" VARNAME default_value
  local label="$1"
  local var_name="$2"
  local default="${3:-}"
  echo -en "  ${BOLD}${YELLOW}?${NC}  ${BOLD}${label}${NC} ${WHITE}[Enter = '$default']${NC}: "
  read -r value
  value="${value:-$default}"
  printf -v "$var_name" '%s' "$value"
}

# ---------------------------------------------------------------------------- #
#  FOLDER PICKER — numbered two-column list, pick by number or type name
#  Usage: pick_folder "Label" VARNAME /base/dir
# ---------------------------------------------------------------------------- #
pick_folder() {
  local label="$1"
  local var_name="$2"
  local base_dir="$3"

  if [[ ! -d "$base_dir" ]]; then
    print_error "Directory not found: $base_dir"
    prompt_required "$label" "$var_name"
    return
  fi

  # Collect entries (files + dirs, no hidden)
  mapfile -t _FOLDERS < <(ls -1 "$base_dir" 2>/dev/null | grep -v '^\.')

  if [[ ${#_FOLDERS[@]} -eq 0 ]]; then
    print_warning "No entries found in $base_dir. Type name manually."
    prompt_required "$label" "$var_name"
    return
  fi

  echo ""
  local _count=${#_FOLDERS[@]}
  local _half=$(( (_count + 1) / 2 ))

  for (( i=0; i<_half; i++ )); do
    local li=$i
    local ri=$(( i + _half ))
    local ln=$(( li + 1 ))
    local left_col
    left_col=$(printf "  ${CYAN}%3d)${NC} %-32s" "$ln" "${_FOLDERS[$li]}")

    if [[ $ri -lt $_count ]]; then
      local rn=$(( ri + 1 ))
      local right_col
      right_col=$(printf "${CYAN}%3d)${NC} %-32s" "$rn" "${_FOLDERS[$ri]}")
    else
      local right_col=""
    fi
    echo -e "${left_col}${right_col}"
  done

  echo ""
  local _picked=""
  while [[ -z "$_picked" ]]; do
    echo -en "  ${BOLD}${YELLOW}?${NC}  ${BOLD}${label}${NC}: "
    read -r _input

    if [[ -z "$_input" ]]; then
      print_error "This field is required."
      continue
    fi

    if [[ "$_input" =~ ^[0-9]+$ ]]; then
      local _idx=$(( _input - 1 ))
      if [[ $_idx -ge 0 && $_idx -lt $_count ]]; then
        _picked="${_FOLDERS[$_idx]}"
        print_success "Selected: ${BOLD}$_picked${NC}"
      else
        print_error "Number out of range. Enter 1–$_count."
      fi
    else
      _picked="$_input"
    fi
  done

  printf -v "$var_name" '%s' "$_picked"
}

# ---------------------------------------------------------------------------- #
#  BRANCH PICKER — lists remote branches from the repo in given dir
#  Usage: pick_branch "Label" VARNAME /full/repo/path
# ---------------------------------------------------------------------------- #
pick_branch() {
  local label="$1"
  local var_name="$2"
  local repo_dir="$3"

  # Fetch latest remote refs so the branch list is current
  print_step "git fetch origin (${repo_dir})..."
  if ! sudo git -C "$repo_dir" fetch origin; then
    print_warning "git fetch failed for $repo_dir — using cached branch list."
  fi

  # Fetch remote branch list
  mapfile -t _BRANCHES < <(
    sudo git -C "$repo_dir" branch -r 2>/dev/null \
      | grep -v '\->' \
      | sed 's|origin/||' \
      | sed 's/^[[:space:]]*//' \
      | sort
  )

  if [[ ${#_BRANCHES[@]} -eq 0 ]]; then
    print_warning "Could not fetch branches from $repo_dir. Type branch name manually."
    prompt_required "$label" "$var_name"
    return
  fi

  echo ""
  local _count=${#_BRANCHES[@]}
  local _half=$(( (_count + 1) / 2 ))

  for (( i=0; i<_half; i++ )); do
    local li=$i
    local ri=$(( i + _half ))
    local ln=$(( li + 1 ))
    local left_col
    left_col=$(printf "  ${CYAN}%3d)${NC} %-32s" "$ln" "${_BRANCHES[$li]}")

    if [[ $ri -lt $_count ]]; then
      local rn=$(( ri + 1 ))
      local right_col
      right_col=$(printf "${CYAN}%3d)${NC} %-32s" "$rn" "${_BRANCHES[$ri]}")
    else
      local right_col=""
    fi
    echo -e "${left_col}${right_col}"
  done

  echo ""
  local _picked=""
  while [[ -z "$_picked" ]]; do
    echo -en "  ${BOLD}${YELLOW}?${NC}  ${BOLD}${label}${NC}: "
    read -r _input

    if [[ -z "$_input" ]]; then
      print_error "This field is required."
      continue
    fi

    if [[ "$_input" =~ ^[0-9]+$ ]]; then
      local _idx=$(( _input - 1 ))
      if [[ $_idx -ge 0 && $_idx -lt $_count ]]; then
        _picked="${_BRANCHES[$_idx]}"
        print_success "Selected: ${BOLD}$_picked${NC}"
      else
        print_error "Number out of range. Enter 1–$_count."
      fi
    else
      _picked="$_input"
    fi
  done

  printf -v "$var_name" '%s' "$_picked"
}

# ---------------------------------------------------------------------------- #
#  TAG PICKER — lists tags from the repo, prefers tags matching the branch name
#  Usage: pick_tag "Label" VARNAME /full/repo/path branch
#  Enter 0 or leave empty to skip (no tag → var set to "")
# ---------------------------------------------------------------------------- #
pick_tag() {
  local label="$1"
  local var_name="$2"
  local repo_dir="$3"
  local branch="$4"

  # Ensure tags are up to date
  sudo git -C "$repo_dir" fetch --tags origin

  # Prefer tags tied to this branch (e.g. branch preReleaseVariantBE → preReleaseVariantBE-v0.3.0)
  # Only show the 10 most recent tags to keep the list manageable.
  mapfile -t _TAGS < <(
    sudo git -C "$repo_dir" tag -l --sort=-version:refname 2>/dev/null \
      | grep "^${branch}" \
      | head -10
  )

  # Fallback: list the 10 most recent tags
  if [[ ${#_TAGS[@]} -eq 0 ]]; then
    mapfile -t _TAGS < <(
      sudo git -C "$repo_dir" tag -l --sort=-version:refname 2>/dev/null \
        | head -10
    )
  fi

  if [[ ${#_TAGS[@]} -eq 0 ]]; then
    print_warning "No tags found in $repo_dir. Enter tag name manually or press Enter to skip."
    prompt_optional "$label" "$var_name" ""
    return
  fi

  echo ""
  local _count=${#_TAGS[@]}
  local _half=$(( (_count + 1) / 2 ))

  for (( i=0; i<_half; i++ )); do
    local li=$i
    local ri=$(( i + _half ))
    local ln=$(( li + 1 ))
    local left_col
    left_col=$(printf "  ${CYAN}%3d)${NC} %-32s" "$ln" "${_TAGS[$li]}")

    if [[ $ri -lt $_count ]]; then
      local rn=$(( ri + 1 ))
      local right_col
      right_col=$(printf "${CYAN}%3d)${NC} %-32s" "$rn" "${_TAGS[$ri]}")
    else
      local right_col=""
    fi
    echo -e "${left_col}${right_col}"
  done

  echo ""
  local _picked=""
  while [[ -z "$_picked" ]]; do
    echo -en "  ${BOLD}${YELLOW}?${NC}  ${BOLD}${label}${NC} ${WHITE}[number / name / 0 = no tag]${NC}: "
    read -r _input

    if [[ -z "$_input" || "$_input" == "0" ]]; then
      _picked="__SKIP__"
      break
    fi

    if [[ "$_input" =~ ^[0-9]+$ ]]; then
      local _idx=$(( _input - 1 ))
      if [[ $_idx -ge 0 && $_idx -lt $_count ]]; then
        _picked="${_TAGS[$_idx]}"
        print_success "Selected: ${BOLD}$_picked${NC}"
      else
        print_error "Number out of range. Enter 1–$_count."
      fi
    else
      _picked="$_input"
    fi
  done

  if [[ "$_picked" == "__SKIP__" ]]; then
    print_info "No tag selected — will deploy branch HEAD."
    printf -v "$var_name" '%s' ""
  else
    printf -v "$var_name" '%s' "$_picked"
  fi
}

# ---------------------------------------------------------------------------- #
#  TAG PROMPT — asks [y/N], then picks a tag if yes
#  Usage: ask_for_tag "LABEL" VARNAME /full/repo/path branch
# ---------------------------------------------------------------------------- #
ask_for_tag() {
  local label="$1"
  local var_name="$2"
  local repo_dir="$3"
  local branch="$4"
  local use_tag=""

  echo ""
  echo -en "  ${BOLD}${YELLOW}?${NC}  ${BOLD}Deploy ${label} from a specific tag? [y/N]${NC}: "
  read -r use_tag

  if [[ "$use_tag" =~ ^[Yy]$ ]]; then
    pick_tag "$label tag" "$var_name" "$repo_dir" "$branch"
  else
    printf -v "$var_name" '%s' ""
  fi
}

# ---------------------------------------------------------------------------- #
#  GIT: FETCH → CHECKOUT → PULL → [CHECKOUT TAG]
# ---------------------------------------------------------------------------- #
git_deploy() {
  # Usage: git_deploy /full/path  branch-name  "LABEL"  [tag]
  local dir="$1"
  local branch="$2"
  local label="$3"
  local tag="${4:-}"

  print_step "[$label] Target directory : ${BOLD}$dir${NC}"

  if [[ ! -d "$dir" ]]; then
    print_error "[$label] Directory does not exist: $dir"
    return 1
  fi

  cd "$dir" || { print_error "[$label] Cannot cd into $dir"; return 1; }

  # ── fetch ──
  print_step "[$label] git fetch origin..."
  if ! sudo git fetch origin; then
    print_error "[$label] git fetch failed. Check network / remote."
    return 1
  fi

  # ── checkout ──
  print_step "[$label] git checkout ${BOLD}$branch${NC}"
  if ! sudo git checkout "$branch"; then
    print_error "[$label] git checkout '$branch' failed. Branch may not exist."
    return 1
  fi

  # ── pull ──
  print_step "[$label] git pull origin ${BOLD}$branch${NC}"
  if ! sudo git pull origin "$branch"; then
    print_error "[$label] git pull failed."
    return 1
  fi

  # ── optional tag checkout ──
  if [[ -n "$tag" ]]; then
    local tag_checkout="$tag"
    # Tags like "-v0.2.0" start with a dash and would be parsed as flags;
    # spell out the full ref so git resolves them correctly.
    [[ "$tag_checkout" == -* ]] && tag_checkout="refs/tags/$tag_checkout"
    print_step "[$label] git checkout tag ${BOLD}$tag${NC}"
    if ! sudo git checkout "$tag_checkout"; then
      print_error "[$label] git checkout tag '$tag' failed. Tag may not exist."
      return 1
    fi
    print_success "[$label] Tag '${BOLD}$tag${NC}' checked out (detached HEAD) ✔"
  fi

  print_success "[$label] Branch '$branch' deployed successfully ✔"
  return 0
}

# ---------------------------------------------------------------------------- #
#  FRONTEND DEPLOY
#  — handles normal pull
#  — handles special index.html preservation for WEBACCOUNTVARIANTQAFRONT
#    and WEBACCOUNTREDIRECTFRONT
# ---------------------------------------------------------------------------- #
frontend_deploy() {
  local folder="$1"
  local branch="$2"
  local tag="${3:-}"
  local dir="$FRONTEND_BASE/$folder"
  local label="FRONTEND:${BOLD}$folder${NC}"

  # ── Check if this folder needs the index.html fix ──
  local needs_index_fix=false
  for special in "${SPECIAL_INDEX_FRONTENDS[@]}"; do
    if [[ "$folder" == "$special" ]]; then
      needs_index_fix=true
      break
    fi
  done

  if [[ "$needs_index_fix" == true ]]; then
    # ─────────────────────────────────────────────────────────────────────────
    # SPECIAL FLOW: preserve base href → rm index.html → pull → restore
    # ─────────────────────────────────────────────────────────────────────────
    print_warning "Special frontend detected: $folder"
    print_info    "Will preserve <base href>, remove index.html, pull, then restore."

    local index_file="$dir/index.html"

    if [[ ! -f "$index_file" ]]; then
      print_error "index.html not found at: $index_file"
      return 1
    fi

    # ── Step 1: Extract base href value ──
    local base_href_value
    base_href_value=$(sudo grep -oP '(?<=<base href=")[^"]+' "$index_file" 2>/dev/null || true)

    # Fallback for systems without perl-compatible grep
    if [[ -z "$base_href_value" ]]; then
      base_href_value=$(sudo grep -o 'base href="[^"]*"' "$index_file" 2>/dev/null \
        | sed 's/base href="//;s/"//' || true)
    fi

    if [[ -z "$base_href_value" ]]; then
      print_error "Could not extract <base href> from $index_file"
      print_info  "Please check the file manually: sudo cat $index_file | grep base"
      return 1
    fi

    print_success "Saved base href value: ${BOLD}$base_href_value${NC}"
    

    # ── Step 2: Remove index.html ──
    print_step "Removing index.html to allow clean pull..."
    if ! sudo rm "$index_file"; then
      print_error "Failed to remove $index_file"
      return 1
    fi
    print_success "index.html removed"

    # ── Step 3: Git operations ──
    print_step "[$folder] git fetch origin..."
    cd "$dir" || { print_error "Cannot cd to $dir"; return 1; }

    if ! sudo git fetch origin; then
      print_error "[$folder] git fetch failed"
      return 1
    fi

    print_step "[$folder] git checkout ${BOLD}$branch${NC}"
    if ! sudo git checkout "$branch"; then
      print_error "[$folder] git checkout '$branch' failed"
      return 1
    fi

    print_step "[$folder] git pull origin ${BOLD}$branch${NC}"
    if ! sudo git pull origin "$branch"; then
      print_error "[$folder] git pull failed"
      return 1
    fi
    print_success "[$folder] Pull successful"

    # ── Step 3b: optional tag checkout ──
    # HEAD now points at the tag (detached), so the index.html restore below
    # will pull from the tagged commit, not the branch head.
    if [[ -n "$tag" ]]; then
      local tag_checkout="$tag"
      [[ "$tag_checkout" == -* ]] && tag_checkout="refs/tags/$tag_checkout"
      print_step "[$folder] git checkout tag ${BOLD}$tag${NC}"
      if ! sudo git checkout "$tag_checkout"; then
        print_error "[$folder] git checkout tag '$tag' failed. Tag may not exist."
        return 1
      fi
      print_success "[$folder] Tag '${BOLD}$tag${NC}' checked out (detached HEAD) ✔"
    fi

    # ── Step 4: Force-restore index.html from git (handles "Already up to date") ──
    # git pull won't restore a deleted file when there are no incoming changes,
    # so we explicitly check it out from HEAD regardless.
    print_step "Restoring index.html from git (git checkout HEAD -- index.html)..."
    if ! sudo git checkout HEAD -- index.html; then
      print_error "Could not restore index.html from git HEAD"
      return 1
    fi
    print_success "index.html restored from git"

    # ── Step 5: Write saved base href into the restored index.html ──
    print_step "Restoring <base href> in the new index.html..."

    if [[ -f "$index_file" ]]; then
      if sudo grep -q '<base href=' "$index_file" 2>/dev/null; then
        # Replace whatever base href the pulled file has
        sudo sed -i "s|<base href=\"[^\"]*\">|<base href=\"$base_href_value\">|g" "$index_file"
        print_success "<base href> replaced → ${BOLD}$base_href_value${NC}"
      else
        # No base tag found — insert after <head>
        sudo sed -i "s|<head>|<head>\n  <base href=\"$base_href_value\">|" "$index_file"
        print_success "<base href> inserted after <head> → ${BOLD}$base_href_value${NC}"
      fi
    else
      print_error "index.html still missing after git checkout HEAD. Check the repo manually."
      return 1
    fi

    # ── Verify ──
    local verify
    verify=$(sudo grep 'base href' "$index_file" 2>/dev/null || echo "NOT FOUND")
    print_info "Verification → found in index.html: $verify"

  else
    # ─────────────────────────────────────────────────────────────────────────
    # NORMAL FLOW
    # ─────────────────────────────────────────────────────────────────────────
    git_deploy "$dir" "$branch" "FRONTEND:$folder" "$tag"
  fi
}

# ---------------------------------------------------------------------------- #
#  BACKEND DEPLOY
#  — does git deploy on main folder
#  — if folder has a load-balance sibling, deploys that too
# ---------------------------------------------------------------------------- #
backend_deploy() {
  local folder="$1"
  local branch="$2"
  local tag="$3"
  local lb_branch="$4"
  local lb_tag="$5"

  # ── Main backend pull ──
  git_deploy "$BACKEND_BASE/$folder" "$branch" "BACKEND:$folder" "$tag"

  # ── Check if this backend has a load-balance sibling ──
  for pair in "${LB_BACKEND_PAIRS[@]}"; do
    local primary="${pair%%:*}"
    local sibling="${pair##*:}"

    if [[ "$folder" == "$primary" ]]; then
      print_blank
      if [[ -n "$lb_tag" ]]; then
        print_warning "Load balance sibling detected: ${BOLD}$sibling${NC} will be pulled (branch: ${BOLD}$lb_branch${NC}, tag: ${BOLD}$lb_tag${NC})."
      else
        print_warning "Load balance sibling detected: ${BOLD}$sibling${NC} will also be pulled (branch: ${BOLD}$lb_branch${NC})."
      fi
      git_deploy "$BACKEND_BASE/$sibling" "$lb_branch" "BACKEND-LB:$sibling" "$lb_tag"
      break
    fi
  done
}

# ---------------------------------------------------------------------------- #
#  SERVICE PICKER — reusable; call with a label and target var name
#  Usage: pick_service "Label shown to user" VARNAME
# ---------------------------------------------------------------------------- #
pick_service() {
  local label="$1"
  local var_name="$2"

  echo -e "\n  ${BOLD}[ $label ]${NC}\n"

  # Fetch all WEB*.service units
  mapfile -t _SVC_LIST < <(
    sudo systemctl list-units --type=service --all --no-legend --no-pager 2>/dev/null \
    | awk '{print $1}' | grep -i '^WEB' | sort
  )

  # Fallback to list-unit-files
  if [[ ${#_SVC_LIST[@]} -eq 0 ]]; then
    mapfile -t _SVC_LIST < <(
      sudo systemctl list-unit-files --type=service --no-legend --no-pager 2>/dev/null \
      | awk '{print $1}' | grep -i '^WEB' | sort
    )
  fi

  if [[ ${#_SVC_LIST[@]} -eq 0 ]]; then
    print_warning "Could not auto-detect services. Enter the service name manually."
    print_info    "Example: WEBPOS.service"
    prompt_required "$label service name" "$var_name"
    return
  fi

  # Print two-column numbered list
  echo -e "  ${WHITE}Available WEB services:${NC}\n"
  local _count=${#_SVC_LIST[@]}
  local _half=$(( (_count + 1) / 2 ))

  for (( i=0; i<_half; i++ )); do
    local li=$i
    local ri=$(( i + _half ))
    local ln=$(( li + 1 ))
    local left_col
    left_col=$(printf "  ${CYAN}%3d)${NC} %-36s" "$ln" "${_SVC_LIST[$li]}")

    if [[ $ri -lt $_count ]]; then
      local rn=$(( ri + 1 ))
      local right_col
      right_col=$(printf "${CYAN}%3d)${NC} %-36s" "$rn" "${_SVC_LIST[$ri]}")
    else
      local right_col=""
    fi
    echo -e "${left_col}${right_col}"
  done

  echo ""

  local _picked=""
  while [[ -z "$_picked" ]]; do
    echo -en "  ${BOLD}${YELLOW}?${NC}  ${BOLD}Enter number or type service name${NC}: "
    read -r _input

    if [[ -z "$_input" ]]; then
      print_error "Service is required."
      continue
    fi

    if [[ "$_input" =~ ^[0-9]+$ ]]; then
      local _idx=$(( _input - 1 ))
      if [[ $_idx -ge 0 && $_idx -lt $_count ]]; then
        _picked="${_SVC_LIST[$_idx]}"
        print_success "Selected: ${BOLD}$_picked${NC}"
      else
        print_error "Number out of range. Enter 1–$_count."
      fi
    else
      _picked="$_input"
      [[ "$_picked" != *.service ]] && _picked="${_picked}.service" \
        && print_info "Auto-appended .service → ${BOLD}$_picked${NC}"
    fi
  done

  printf -v "$var_name" '%s' "$_picked"
}

# ---------------------------------------------------------------------------- #
#  SHOW A SERVICE'S FULL STATUS FOR A FEW SECONDS
#  Usage: show_status_for "svc.service"
# ---------------------------------------------------------------------------- #
show_status_for() {
  local svc="$1"
  print_step "Status: ${BOLD}$svc${NC} (displaying for ${BOLD}${STATUS_VIEW_SECONDS}s${NC})..."
  sudo systemctl status "$svc" --no-pager --full -n 10 2>&1 | sed 's/^/  /' || true
  sleep "$STATUS_VIEW_SECONDS"
}

# ---------------------------------------------------------------------------- #
#  RESTART A SINGLE SERVICE (used by restart_services loop)
# ---------------------------------------------------------------------------- #
_restart_one_service() {
  local svc="$1"
  print_step "Restarting: ${BOLD}$svc${NC}"

  local found=0
  if sudo systemctl list-units --type=service --all 2>/dev/null | grep -q "^$svc[[:space:]]"; then
    found=1
  elif sudo systemctl list-unit-files --type=service 2>/dev/null | grep -q "^$svc[[:space:]]"; then
    found=1
  fi

  if [[ $found -eq 0 ]]; then
    print_warning "'$svc' not found in systemctl — attempting anyway..."
  fi

  if sudo systemctl restart "$svc"; then
    local status
    status=$(sudo systemctl is-active "$svc")
    print_success "$svc → ${BOLD}$status${NC}"
    print_blank
    show_status_for "$svc"
    print_blank
  else
    print_error "$svc restart FAILED"
    print_info  "Logs:  sudo journalctl -u $svc -n 50 --no-pager"
  fi
}

# ---------------------------------------------------------------------------- #
#  SERVICE RESTARTS — restarts nginx + all backend services passed as args
#  Usage: restart_services "SVC1.service" ["SVC2.service" ...]
# ---------------------------------------------------------------------------- #
restart_services() {
  print_section "🔄  Restarting Services"

  # ── Nginx ──
  print_step "Restarting nginx..."
  if sudo systemctl restart nginx; then
    local nginx_status
    nginx_status=$(sudo systemctl is-active nginx)
    print_success "nginx → ${BOLD}$nginx_status${NC}"
    print_blank
    show_status_for "nginx"
    print_blank
  else
    print_error "nginx restart FAILED — check: sudo systemctl status nginx"
  fi

  print_blank

  # ── All backend services ──
  for svc in "$@"; do
    _restart_one_service "$svc"
    print_blank
  done
}

# ---------------------------------------------------------------------------- #
#  SUMMARY CARD + CONFIRMATION
# ---------------------------------------------------------------------------- #
print_summary_and_confirm() {
  echo ""
  echo -e "${BOLD}${MAGENTA}  ╔══════════════════════════════════════════════════════════╗${NC}"
  echo -e "${BOLD}${MAGENTA}  ║               DEPLOYMENT PLAN — REVIEW                  ║${NC}"
  echo -e "${BOLD}${MAGENTA}  ╠══════════════════════════════════════════════════════════╣${NC}"
  echo -e "${BOLD}${MAGENTA}  ║${NC}  🚀 Deploy Mode      : ${BOLD}${DEPLOY_MODE}${NC}"
  if [[ "$DEPLOY_MODE" == "both" || "$DEPLOY_MODE" == "backend" ]]; then
    echo -e "${BOLD}${MAGENTA}  ║${NC}  🔧 Backend Folder   : ${BOLD}${BACKEND_FOLDER}${NC}"
    echo -e "${BOLD}${MAGENTA}  ║${NC}  🌿 Backend Branch   : ${BOLD}${BACKEND_BRANCH}${NC}"
    if [[ -n "$BACKEND_TAG" ]]; then
      echo -e "${BOLD}${MAGENTA}  ║${NC}  🏷️  Backend Tag      : ${BOLD}${BACKEND_TAG}${NC}"
    fi
    echo -e "${BOLD}${MAGENTA}  ║${NC}  ⚙️  Backend Service  : ${BOLD}${BACKEND_SERVICE}${NC}"
    if [[ -n "$LB_SERVICE" ]]; then
      echo -e "${BOLD}${MAGENTA}  ║${NC}  ⚙️  LB Service       : ${BOLD}${LB_SERVICE}${NC}"
      echo -e "${BOLD}${MAGENTA}  ║${NC}  🌿 LB Branch       : ${BOLD}${LB_BRANCH}${NC}"
      if [[ -n "$LB_TAG" ]]; then
        echo -e "${BOLD}${MAGENTA}  ║${NC}  🏷️  LB Tag          : ${BOLD}${LB_TAG}${NC}"
      fi
    fi
  fi
  if [[ "$DEPLOY_MODE" == "both" || "$DEPLOY_MODE" == "frontend" ]]; then
    echo -e "${BOLD}${MAGENTA}  ║${NC}  🌐 Frontend Folder  : ${BOLD}${FRONTEND_FOLDER}${NC}"
    echo -e "${BOLD}${MAGENTA}  ║${NC}  🌿 Frontend Branch  : ${BOLD}${FRONTEND_BRANCH}${NC}"
    if [[ -n "$FRONTEND_TAG" ]]; then
      echo -e "${BOLD}${MAGENTA}  ║${NC}  🏷️  Frontend Tag    : ${BOLD}${FRONTEND_TAG}${NC}"
    fi
  fi

  # Flag special cases
  if [[ "$DEPLOY_MODE" == "both" || "$DEPLOY_MODE" == "frontend" ]]; then
    for special in "${SPECIAL_INDEX_FRONTENDS[@]}"; do
      if [[ "$FRONTEND_FOLDER" == "$special" ]]; then
        echo -e "${BOLD}${MAGENTA}  ║${NC}  ⚠️  ${YELLOW}index.html base-href fix will be applied${NC}"
      fi
    done
  fi
  if [[ "$DEPLOY_MODE" == "both" || "$DEPLOY_MODE" == "backend" ]]; then
    for pair in "${LB_BACKEND_PAIRS[@]}"; do
      local primary="${pair%%:*}"
      local sibling="${pair##*:}"
      if [[ "$BACKEND_FOLDER" == "$primary" ]]; then
        echo -e "${BOLD}${MAGENTA}  ║${NC}  ⚠️  ${YELLOW}Load-balance sibling ${BOLD}$sibling${NC}${YELLOW} will also be pulled${NC}"
      fi
    done
  fi

  echo -e "${BOLD}${MAGENTA}  ╚══════════════════════════════════════════════════════════╝${NC}"
  echo ""

  local confirm
  echo -en "  ${BOLD}${YELLOW}?${NC}  ${BOLD}Proceed with deployment? [y/N]${NC}: "
  read -r confirm
  if [[ ! "$confirm" =~ ^[Yy]$ ]]; then
    print_blank
    print_warning "Deployment cancelled by user."
    print_blank
    exit 0
  fi
}

# ---------------------------------------------------------------------------- #
#  FINAL STATUS REPORT
# ---------------------------------------------------------------------------- #
print_done() {
  local exit_code="$1"
  echo ""
  if [[ "$exit_code" -eq 0 ]]; then
    echo -e "${BOLD}${GREEN}  ╔══════════════════════════════════════════════════════════╗${NC}"
    echo -e "${BOLD}${GREEN}  ║          ✔  DEPLOYMENT COMPLETED SUCCESSFULLY            ║${NC}"
    echo -e "${BOLD}${GREEN}  ╚══════════════════════════════════════════════════════════╝${NC}"
  else
    echo -e "${BOLD}${RED}  ╔══════════════════════════════════════════════════════════╗${NC}"
    echo -e "${BOLD}${RED}  ║       ✘  DEPLOYMENT COMPLETED WITH ERRORS                ║${NC}"
    echo -e "${BOLD}${RED}  ╚══════════════════════════════════════════════════════════╝${NC}"
  fi
  echo ""
  echo ""
}

# ---------------------------------------------------------------------------- #
#  TRAP: catch unexpected exits
# ---------------------------------------------------------------------------- #
trap 'EXIT_CODE=$?; if [[ $EXIT_CODE -ne 0 ]]; then
  echo "";
fi' EXIT

# ---------------------------------------------------------------------------- #
#  SMART DEPLOY — paste an update message and auto-resolve everything
# ---------------------------------------------------------------------------- #

# Resolve a site config from the SITES table. Sets:
#   BACKEND_FOLDER, BACKEND_SERVICE, FRONTEND_FOLDER, LB_FOLDER, LB_SERVICE
# Matches on domain + optional branch keyword (case-insensitive).
# Refuses (exit 1) if the domain is not configured.
resolve_site() {
  local domain="$1"
  local branch="$2"
  local branch_lc
  branch_lc=$(printf '%s' "$branch" | tr '[:upper:]' '[:lower:]')

  local default_found=""   # holds the empty-keyword entry for this domain
  local resolved=""

  for entry in "${SITES[@]}"; do
    IFS='|' read -r s_domain s_match s_be_folder s_be_svc s_fe_folder s_lb_folder s_lb_svc <<< "$entry"

    if [[ "$domain" != "$s_domain" ]]; then
      continue
    fi

    if [[ -z "$s_match" ]]; then
      default_found="$entry"
      continue
    fi

    local match_lc
    match_lc=$(printf '%s' "$s_match" | tr '[:upper:]' '[:lower:]')
    if [[ "$branch_lc" == *"$match_lc"* ]]; then
      resolved="$entry"
      print_success "Resolved site config for: ${BOLD}$s_domain${NC} (branch match: ${BOLD}$s_match${NC})"
      break
    fi
  done

  if [[ -z "$resolved" && -n "$default_found" ]]; then
    resolved="$default_found"
    print_success "Resolved site config for: ${BOLD}$domain${NC}"
  fi

  if [[ -z "$resolved" ]]; then
    print_error "Domain '$domain' is not configured in the SITES table."
    print_info  "Add it to SITES[] near the top of the script, then re-run."
    return 1
  fi

  IFS='|' read -r s_domain s_match s_be_folder s_be_svc s_fe_folder s_lb_folder s_lb_svc <<< "$resolved"
  BACKEND_FOLDER="$s_be_folder"
  BACKEND_SERVICE="$s_be_svc"
  FRONTEND_FOLDER="$s_fe_folder"
  LB_FOLDER="$s_lb_folder"
  LB_SERVICE="$s_lb_svc"
  return 0
}

# Split a raw "branch[-vX.Y.Z]" value into branch + tag.
# The git tag is the FULL combined string (e.g. preReleaseVariantBE-v0.13.0),
# NOT just the version. Used identically for frontend, backend and (via
# inheritance) the LB sibling.
# Usage: parse_branch_tag "raw-value" BRANCH_VAR TAG_VAR
parse_branch_tag() {
  local raw="$1"
  local branch_var="$2"
  local tag_var="$3"
  local branch="" tag=""

  if [[ "$raw" =~ ^(.*)-v[0-9]+ ]]; then
    branch="${BASH_REMATCH[1]}"
    tag="$raw"
  else
    branch="$raw"
    tag=""
  fi

  printf -v "$branch_var" '%s' "$branch"
  printf -v "$tag_var" '%s' "$tag"
}

# Parse a pasted update message. Extracts:
#   SITE_DOMAIN, FRONTEND_BRANCH, FRONTEND_TAG, BACKEND_BRANCH, BACKEND_TAG
# Message format:
#   frontend: preReleaseWEBPOS-Variant-v0.2.0
#   backend: variantBEQA-v0.1.0
#   Please update the above channel in: webredirect.himshang.com.np
# Frontend, backend and (via inheritance) LB all use the SAME split logic
# (parse_branch_tag): first token = "branch[-vX.Y.Z]", the git tag is the
# FULL combined string. A bare version like "3.113.297" or a space-separated
# second token is ignored (no -vN suffix on the token → no tag).
parse_update_message() {
  local msg="$1"

  # ── domain: prefer a token that matches a configured SITES domain ──
  # (case-insensitive, fixed-string). Falls back to a generic TLD regex only
  # if no configured domain appears in the message.
  SITE_DOMAIN=""
  for entry in "${SITES[@]}"; do
    local s_domain="${entry%%|*}"
    if printf '%s\n' "$msg" | grep -qiF -- "$s_domain"; then
      SITE_DOMAIN="$s_domain"
      break
    fi
  done

  if [[ -z "$SITE_DOMAIN" ]]; then
    SITE_DOMAIN=$(printf '%s\n' "$msg" \
      | grep -oE '[a-zA-Z0-9.-]+\.(himshang\.com\.np|[a-z]{2,})' \
      | tail -1)
  fi

  if [[ -z "$SITE_DOMAIN" ]]; then
    print_error "Could not find a domain in the message."
    return 1
  fi

  # ── frontend: first token after "frontend:" — same split as backend ──
  FRONTEND_BRANCH=""
  FRONTEND_TAG=""
  local fe_raw
  fe_raw=$(printf '%s\n' "$msg" \
    | grep -i '^frontend:' \
    | head -1 \
    | sed 's/^[Ff]rontend[[:space:]]*:[[:space:]]*//' \
    | awk '{print $1}')

  if [[ -n "$fe_raw" ]]; then
    parse_branch_tag "$fe_raw" FRONTEND_BRANCH FRONTEND_TAG
    if [[ -n "$FRONTEND_TAG" ]]; then
      print_info "Frontend: branch=${BOLD}$FRONTEND_BRANCH${NC} tag=${BOLD}$FRONTEND_TAG${NC}"
    else
      print_info "Frontend: branch=${BOLD}$FRONTEND_BRANCH${NC} (no tag)"
    fi
  fi

# ── backend: first token after "backend:" — same split as frontend ──
  #  The git tag is the FULL combined string (branch + "-" + version),
  #  e.g. preReleaseVariantBE-v0.13.0, NOT just v0.13.0.
  local be_raw
  be_raw=$(printf '%s\n' "$msg" \
    | grep -i '^backend:' \
    | head -1 \
    | sed 's/^[Bb]ackend[[:space:]]*:[[:space:]]*//' \
    | awk '{print $1}')

  if [[ -n "$be_raw" ]]; then
    parse_branch_tag "$be_raw" BACKEND_BRANCH BACKEND_TAG
    if [[ -n "$BACKEND_TAG" ]]; then
      print_info "Backend: branch=${BOLD}$BACKEND_BRANCH${NC} tag=${BOLD}$BACKEND_TAG${NC}"
    else
      print_info "Backend: branch=${BOLD}$BACKEND_BRANCH${NC} (no tag)"
    fi
  fi

  local smart_side="${2:-both}"

  if [[ "$smart_side" == "both" || "$smart_side" == "frontend" ]]; then
    if [[ -z "$FRONTEND_BRANCH" ]]; then
      print_error "No 'frontend:' line found in the message."
      print_info  "Paste a message that includes a frontend: line."
      return 1
    fi
  fi

  if [[ "$smart_side" == "both" || "$smart_side" == "backend" ]]; then
    if [[ -z "$BACKEND_BRANCH" ]]; then
      print_error "No 'backend:' line found in the message."
      print_info  "Paste a message that includes a backend: line."
      return 1
    fi
  fi

  return 0
}

# Smart deploy entry: paste message → parse → resolve → print plan → deploy
smart_deploy() {
  print_section "📨  Smart Deploy — Paste Update Message"

  print_info    "Paste the update message below, then press ${BOLD}Ctrl+D${NC} on a new line to finish."
  print_blank

  local msg="" line=""
  while IFS= read -r line; do
    msg+="$line"$'\n'
  done

  msg="$(printf '%s' "$msg" | sed '/^[[:space:]]*$/d')"
  if [[ -z "$msg" ]]; then
    print_error "No message received."
    return 1
  fi

  # ── Ask which side to deploy ──
  print_blank
  echo -e "  ${BOLD}Which side to deploy?${NC}"
  echo ""
  echo -e "  ${CYAN}  1)${NC}  Both Frontend & Backend"
  echo -e "  ${CYAN}  2)${NC}  Backend only"
  echo -e "  ${CYAN}  3)${NC}  Frontend only"
  echo ""

  SMART_SUBMODE=""
  while [[ -z "$SMART_SUBMODE" ]]; do
    echo -en "  ${BOLD}${YELLOW}?${NC}  ${BOLD}Enter choice [1/2/3]${NC}: "
    read -r side_input
    case "$side_input" in
      1) SMART_SUBMODE="both"     ; print_success "Deploy: Both Frontend & Backend" ;;
      2) SMART_SUBMODE="backend"  ; print_success "Deploy: Backend only" ;;
      3) SMART_SUBMODE="frontend" ; print_success "Deploy: Frontend only" ;;
      *) print_error "Invalid choice. Enter 1, 2, or 3." ;;
    esac
  done

  print_blank
  if ! parse_update_message "$msg" "$SMART_SUBMODE"; then
    return 1
  fi

  print_blank
  print_info "Domain found: ${BOLD}$SITE_DOMAIN${NC}"
  if [[ "$SMART_SUBMODE" == "both" || "$SMART_SUBMODE" == "frontend" ]]; then
    if [[ -n "$FRONTEND_TAG" ]]; then
      print_info "Frontend: branch=${BOLD}$FRONTEND_BRANCH${NC} tag=${BOLD}$FRONTEND_TAG${NC}"
    else
      print_info "Frontend: branch=${BOLD}$FRONTEND_BRANCH${NC} (no tag)"
    fi
  fi
  if [[ "$SMART_SUBMODE" == "both" || "$SMART_SUBMODE" == "backend" ]]; then
    if [[ -n "$BACKEND_TAG" ]]; then
      print_info "Backend: branch=${BOLD}$BACKEND_BRANCH${NC} tag=${BOLD}$BACKEND_TAG${NC}"
    else
      print_info "Backend: branch=${BOLD}$BACKEND_BRANCH${NC} (no tag)"
    fi
  fi

  # ── Resolve site (refuses if unknown) ──
  print_blank
  if ! resolve_site "$SITE_DOMAIN" "$BACKEND_BRANCH"; then
    return 1
  fi

  print_blank
  echo -e "  ${BOLD}Resolved plan:${NC}"
  if [[ "$SMART_SUBMODE" == "both" || "$SMART_SUBMODE" == "backend" ]]; then
    echo -e "    ${BLUE}▶${NC} Backend  : ${BOLD}$BACKEND_FOLDER${NC} → service ${BOLD}$BACKEND_SERVICE${NC}"
    if [[ -n "$LB_FOLDER" ]]; then
      echo -e "    ${BLUE}▶${NC} LB       : ${BOLD}$LB_FOLDER${NC} → service ${BOLD}$LB_SERVICE${NC} (same branch/tag as backend)"
    fi
  fi
  if [[ "$SMART_SUBMODE" == "both" || "$SMART_SUBMODE" == "frontend" ]]; then
    echo -e "    ${BLUE}▶${NC} Frontend: ${BOLD}$FRONTEND_FOLDER${NC}"
  fi
  print_blank

  return 0
}

# ============================================================================ #
#                                   MAIN
# ============================================================================ #

print_header

# ── Section 1: Deployment mode ──────────────────────────────────────────────
print_section "📋  Deployment Configuration"

print_blank
echo -e "  ${BOLD}What do you want to deploy?${NC}"
echo ""
echo -e "  ${CYAN}  1)${NC}  Both Frontend & Backend"
echo -e "  ${CYAN}  2)${NC}  Backend only"
echo -e "  ${CYAN}  3)${NC}  Frontend only"
echo -e "  ${CYAN}  4)${NC}  ${GREEN}Smart Deploy${NC} (paste update message)"
echo ""

DEPLOY_MODE=""
while [[ -z "$DEPLOY_MODE" ]]; do
  echo -en "  ${BOLD}${YELLOW}?${NC}  ${BOLD}Enter choice [1/2/3/4]${NC}: "
  read -r mode_input
  case "$mode_input" in
    1) DEPLOY_MODE="both"     ; print_success "Mode: Both Frontend & Backend" ;;
    2) DEPLOY_MODE="backend"  ; print_success "Mode: Backend only" ;;
    3) DEPLOY_MODE="frontend" ; print_success "Mode: Frontend only" ;;
    4) DEPLOY_MODE="smart"    ; print_success "Mode: Smart Deploy" ;;
    *) print_error "Invalid choice. Enter 1, 2, 3, or 4." ;;
  esac
done

# ── Section 2: Collect inputs based on mode ─────────────────────────────────

# Initialise all vars so summary card never hits unbound errors
BACKEND_FOLDER="" ; BACKEND_BRANCH="" ; BACKEND_TAG=""
FRONTEND_FOLDER="" ; FRONTEND_BRANCH="" ; FRONTEND_TAG=""
BACKEND_SERVICE="" ; LB_SERVICE="" ; LB_BRANCH="" ; LB_TAG=""

# SMART MODE — paste message, resolve site, no manual picking
SMART_MODE=0
if [[ "$DEPLOY_MODE" == "smart" ]]; then
  SMART_MODE=1
  print_blank
  if ! smart_deploy; then
    print_done 1
    exit 1
  fi

  # Smart mode uses sub-mode for deploy scope; LB uses same branch/tag as backend
  DEPLOY_MODE="$SMART_SUBMODE"
  LB_BRANCH="$BACKEND_BRANCH"
  LB_TAG="$BACKEND_TAG"
  print_success "Smart mode: all inputs resolved."
  print_blank
  print_section "📋  Deployment Configuration"
fi

# BACKEND inputs
if [[ "$SMART_MODE" == "0" && ( "$DEPLOY_MODE" == "both" || "$DEPLOY_MODE" == "backend" ) ]]; then
  print_blank
  echo -e "  ${BOLD}[ BACKEND ]${NC}"
  pick_folder "Backend folder" BACKEND_FOLDER "$BACKEND_BASE"
  pick_branch "Backend branch" BACKEND_BRANCH "$BACKEND_BASE/$BACKEND_FOLDER"
  ask_for_tag "backend" BACKEND_TAG "$BACKEND_BASE/$BACKEND_FOLDER" "$BACKEND_BRANCH"
fi

# FRONTEND inputs
if [[ "$SMART_MODE" == "0" && ( "$DEPLOY_MODE" == "both" || "$DEPLOY_MODE" == "frontend" ) ]]; then
  print_blank
  echo -e "  ${BOLD}[ FRONTEND ]${NC}"
  pick_folder "Frontend folder" FRONTEND_FOLDER "$FRONTEND_BASE"
  pick_branch "Frontend branch" FRONTEND_BRANCH "$FRONTEND_BASE/$FRONTEND_FOLDER"
  ask_for_tag "frontend" FRONTEND_TAG "$FRONTEND_BASE/$FRONTEND_FOLDER" "$FRONTEND_BRANCH"
fi

# SERVICE inputs — only needed when backend is involved
if [[ "$SMART_MODE" == "0" && ( "$DEPLOY_MODE" == "both" || "$DEPLOY_MODE" == "backend" ) ]]; then
  print_blank

  # Primary service
  pick_service "BACKEND SERVICE" BACKEND_SERVICE

  # LB sibling service (only if LB pair detected)
  for pair in "${LB_BACKEND_PAIRS[@]}"; do
    _lb_primary="${pair%%:*}"
    _lb_sibling="${pair##*:}"
    if [[ "$BACKEND_FOLDER" == "$_lb_primary" ]]; then
      print_blank
      print_warning "Load-balance case: ${BOLD}$_lb_sibling${NC} also needs a service restart."
      pick_service "LB SIBLING SERVICE ($_lb_sibling)" LB_SERVICE
      print_blank
      print_info "Select branch for load-balance folder: ${BOLD}$_lb_sibling${NC}"
      pick_branch "LB sibling branch" LB_BRANCH "$BACKEND_BASE/$_lb_sibling"
      ask_for_tag "LB sibling" LB_TAG "$BACKEND_BASE/$_lb_sibling" "$LB_BRANCH"
      break
    fi
  done
fi

# ── Section 3: Summary + confirm ────────────────────────────────────────────
print_summary_and_confirm

# ── Section 4: Execute deployments ──────────────────────────────────────────
BACKEND_EXIT=0
FRONTEND_EXIT=0

if [[ "$DEPLOY_MODE" == "both" || "$DEPLOY_MODE" == "backend" ]]; then
  print_section "🔧  Backend Deployment"
  backend_deploy "$BACKEND_FOLDER" "$BACKEND_BRANCH" "$BACKEND_TAG" "$LB_BRANCH" "$LB_TAG" || BACKEND_EXIT=$?

  if [[ $BACKEND_EXIT -ne 0 ]]; then
    print_error "Backend deployment encountered errors."
    if [[ "$DEPLOY_MODE" == "both" ]]; then
      echo -en "  ${BOLD}${YELLOW}?${NC}  ${BOLD}Continue to frontend deployment anyway? [y/N]${NC}: "
      read -r continue_on_error
      if [[ ! "$continue_on_error" =~ ^[Yy]$ ]]; then
        print_warning "Deployment halted at backend step."
        print_done 1
        exit 1
      fi
    fi
  fi
fi

if [[ "$DEPLOY_MODE" == "both" || "$DEPLOY_MODE" == "frontend" ]]; then
  print_section "🌐  Frontend Deployment"
  frontend_deploy "$FRONTEND_FOLDER" "$FRONTEND_BRANCH" "$FRONTEND_TAG" || FRONTEND_EXIT=$?

  if [[ $FRONTEND_EXIT -ne 0 ]]; then
    print_error "Frontend deployment encountered errors."
    echo -en "  ${BOLD}${YELLOW}?${NC}  ${BOLD}Continue to service restart anyway? [y/N]${NC}: "
    read -r continue_on_error
    if [[ ! "$continue_on_error" =~ ^[Yy]$ ]]; then
      print_warning "Deployment halted at frontend step."
      print_done 1
      exit 1
    fi
  fi
fi

# ── Section 5: Restart services ─────────────────────────────────────────────
# nginx always restarts regardless of mode
# backend service(s) only restart when backend was deployed
if [[ "$DEPLOY_MODE" == "both" || "$DEPLOY_MODE" == "backend" ]]; then
  if [[ -n "$LB_SERVICE" ]]; then
    restart_services "$BACKEND_SERVICE" "$LB_SERVICE"
  else
    restart_services "$BACKEND_SERVICE"
  fi
else
  # frontend-only — restart nginx only, no backend service
  print_section "🔄  Restarting Services"
  print_step "Restarting nginx..."
  if sudo systemctl restart nginx; then
    nginx_status=$(sudo systemctl is-active nginx)
    print_success "nginx → ${BOLD}$nginx_status${NC}"
    print_blank
    show_status_for "nginx"
    print_blank
  else
    print_error "nginx restart FAILED — check: sudo systemctl status nginx"
  fi
fi

# ── Done ────────────────────────────────────────────────────────────────────
OVERALL_EXIT=$(( BACKEND_EXIT + FRONTEND_EXIT ))
print_done "$OVERALL_EXIT"

exit "$OVERALL_EXIT"

