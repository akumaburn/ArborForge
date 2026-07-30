#!/bin/bash
set -euo pipefail

CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/arborforge"
BIN_DIR="${XDG_BIN_HOME:-$HOME/.local/bin}"
SERVICE_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/systemd/user"

echo "ArborForge Installer"
echo "===================="

# Detect if running as root for system-wide install
if [ "$EUID" -eq 0 ]; then
  BIN_DIR="/usr/local/bin"
  SERVICE_DIR="/etc/systemd/system"
  CONFIG_DIR="/etc/arborforge"
  SYSTEM_WIDE=true
else
  SYSTEM_WIDE=false
fi

# Build binary
echo "Building ArborForge..."
cd "$(dirname "$0")"
go build -o arborforge -ldflags="-s -w" .

# Install binary
mkdir -p "$BIN_DIR"
cp arborforge "$BIN_DIR/arborforge"
chmod +x "$BIN_DIR/arborforge"
echo "Installed binary to $BIN_DIR/arborforge"

# Create config
mkdir -p "$CONFIG_DIR"
if [ ! -f "$CONFIG_DIR/env" ]; then
  cat > "$CONFIG_DIR/env" << 'ENVEOF'
# ArborForge Configuration
# Set your password here (required)
ARBORFORGE_PASSWORD=changeme

# Server port (default: 8080)
# ARBORFORGE_PORT=8080

# Session TTL in seconds (default: 86400 = 24h)
# ARBORFORGE_SESSION_TTL=86400

# Thumbnail cache directory (default: /tmp/arborforge-thumbs)
# ARBORFORGE_THUMB_DIR=/tmp/arborforge-thumbs

# Data directory for persistent data like ratings (default: /tmp/arborforge-data)
# ARBORFORGE_DATA_DIR=/tmp/arborforge-data

# Enable request logging (default: true)
# ARBORFORGE_LOG=true

# Allow access to /root (default: false)
# ARBORFORGE_ALLOW_ROOT=false
ENVEOF
  echo "Created config file at $CONFIG_DIR/env"
  echo "  *** IMPORTANT: Edit $CONFIG_DIR/env and set ARBORFORGE_PASSWORD ***"
else
  echo "Config file already exists at $CONFIG_DIR/env"
fi

# Install systemd service
mkdir -p "$SERVICE_DIR"

if [ "$SYSTEM_WIDE" = true ]; then
  cat > "$SERVICE_DIR/arborforge.service" << 'SERVICEEOF'
[Unit]
Description=ArborForge - Web File Manager
After=network.target

[Service]
Type=simple
EnvironmentFile=-/etc/arborforge/env
ExecStart=/usr/local/bin/arborforge
Restart=on-failure
RestartSec=5
LimitNOFILE=65536
AmbientCapabilities=CAP_DAC_READ_SEARCH CAP_DAC_OVERRIDE

[Install]
WantedBy=multi-user.target
SERVICEEOF
  echo "Installed system service to $SERVICE_DIR/arborforge.service"
  echo ""
  echo "Start with: sudo systemctl enable --now arborforge"
else
  cat > "$SERVICE_DIR/arborforge.service" << 'SERVICEEOF'
[Unit]
Description=ArborForge - Web File Manager
After=network.target

[Service]
Type=simple
EnvironmentFile=%h/.config/arborforge/env
ExecStart=%h/.local/bin/arborforge
Restart=on-failure
RestartSec=5
LimitNOFILE=65536

[Install]
WantedBy=default.target
SERVICEEOF
  echo "Installed user service to $SERVICE_DIR/arborforge.service"
  echo ""
  echo "Start with: systemctl --user enable --now arborforge"
fi

echo ""
echo "Installation complete!"
echo "======================"
echo ""
echo "1. Set your password in $CONFIG_DIR/env"
echo "2. Start the service:"
if [ "$SYSTEM_WIDE" = true ]; then
  echo "   sudo systemctl enable --now arborforge"
else
  echo "   systemctl --user enable --now arborforge"
fi
echo "3. Open http://localhost:${ARBORFORGE_PORT:-8080} in your browser"
echo ""
echo "On Arch Linux:"
echo "  pacman -S arborforge   # (when packaged)"
echo ""
echo "Manual start (foreground):"
echo "  ARBORFORGE_PASSWORD=yourpass $BIN_DIR/arborforge"
