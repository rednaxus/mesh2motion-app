# Local dev server (Vite) under pm2: http://localhost:8810. Requires node and pm2.
CONFIG_FILE := ecosystem.config.cjs
PORT        := 8810
NODE_STAMP  := node_modules/.package-lock.json

.PHONY: run start stop restart status logs delete install dev build test lint

# Targets name the config or the mesh2motion app so they leave other pm2 apps
# on this machine alone.
run: start
	@curl -fsS --retry 30 --retry-delay 1 --retry-connrefused --max-time 30 -o /dev/null http://localhost:$(PORT)/ \
	  || { echo "Did not come up; check: make logs"; exit 1; }
	@echo "Ready: http://localhost:$(PORT)"

start: install
	pm2 startOrRestart $(CONFIG_FILE) --update-env

stop restart delete:
	pm2 $@ $(CONFIG_FILE)

status:
	pm2 status

logs:
	pm2 logs mesh2motion --lines 100

# Foreground, for debugging; stop the pm2 one first (same port).
dev: install
	npm run dev -- --port $(PORT) --strictPort

build: install
	npm run build

test: install
	npm test -- --run

lint: install
	npm run lint

install: $(NODE_STAMP)

$(NODE_STAMP): package.json package-lock.json
	npm ci --no-audit --no-fund
	@touch $@
