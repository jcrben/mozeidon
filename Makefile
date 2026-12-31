build-firefox-addon:
	cd firefox-addon && ./build.sh
build-chrome-addon:
	cd chrome-addon && ./build.local.sh
build-cli:
	cd cli && go build

test-cli:
	cd cli && go test ./...

test-firefox-addon:
	cd firefox-addon && npm test

test: test-cli test-firefox-addon

all: build-cli build-firefox-addon build-chrome-addon

.PHONY: bx-cli bx-browser bx-test bx-e2e
bx-cli:
	go -C cli build -mod=readonly -trimpath -o ../bx-dist/bx-browser ./cmd/bx-browser

bx-browser:
	mise exec go@1.27.5 node@$(strip $(file <firefox-addon/.nvmrc)) -- node scripts/build-browser.mjs

bx-test: test-cli
	mise -C firefox-addon exec node@$(strip $(file <firefox-addon/.nvmrc)) -- node node_modules/vitest/vitest.mjs run

bx-e2e:
	mise exec node@$(strip $(file <firefox-addon/.nvmrc)) -- node scripts/test-browser.mjs
