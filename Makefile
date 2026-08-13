.PHONY: build test lint all
all: lint test
build:
	npm run build
test:
	npm test
lint:
	npm run lint
