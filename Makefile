.PHONY: build test lint all
all: lint test
build:
	npm run build
test:
	npm test
lint:
	npm run lint

# Dong goi kernel vao plugin de plugin tu chay duoc, khong can cai wos rieng.
# Kernel zero-dependency nen chi la mot cay .js, khong keo theo node_modules.
bundle: build
	rm -rf plugin/bin && cp -R dist plugin/bin
