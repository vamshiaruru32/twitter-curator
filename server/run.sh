#!/bin/bash

# Twitter Content Filter - Server Startup Script
# Requires: Python 3.10+, Claude Code authenticated

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# Check if virtual environment exists
if [ ! -d "venv" ]; then
    echo "Creating virtual environment..."
    python3 -m venv venv
fi

# Activate virtual environment
source venv/bin/activate

# Install dependencies
echo "Installing dependencies..."
pip install -q -r requirements.txt

# Start server
echo "Starting classification server on http://localhost:5555"
echo "Press Ctrl+C to stop"
python main.py
