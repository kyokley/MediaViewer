.PHONY: build build-dev up up-no-daemon tests attach shell help list static push publish all clean test

UID := 1000
NO_CACHE ?= 0
USE_HOST_NET ?= 0

export UID

RUN_TEST_COMMAND = DJANGO_SETTINGS_MODULE=mysite.docker_settings MV_DB_HOST=127.0.0.1 SKIP_LOADING_TVDB_CONFIG=1 uv run --locked --python 3.14

DOCKER_COMPOSE_EXECUTABLE=$$(command -v docker-compose >/dev/null 2>&1 && echo 'docker-compose' || echo 'docker compose')

help: ## This help
	@grep -F "##" $(MAKEFILE_LIST) | grep -vF '@grep -F "##" $$(MAKEFILE_LIST)' | sed -r 's/(:).*##/\1/' | sort

list: ## List all targets
	@make -qp | awk -F':' '/^[a-zA-Z0-9][^$$#\/\t=]*:([^=]|$$)/ {split($$1,A,/ /);for(i in A)print A[i]}'

_build: touch-history
	docker build \
		$$(test ${USE_HOST_NET} -ne 0 && echo "--network=host" || echo "") \
		$$(test ${NO_CACHE} -ne 0 && echo "--no-cache" || echo "") \
		--build-arg UID=${UID} \
		--tag=kyokley/mediaviewer \
		--target=prod \
		.

build: _build ## Build prod-like container

build-dev: touch-history ## Build dev container
	docker build \
		$$(test ${USE_HOST_NET} -ne 0 && echo "--network=host" || echo "") \
		$$(test ${NO_CACHE} -ne 0 && echo "--no-cache" || echo "") \
		--build-arg UID=${UID} \
		--tag=kyokley/mediaviewer \
		--target=dev \
		.

up: touch-history ## Bring up containers and daemonize
	${DOCKER_COMPOSE_EXECUTABLE} up -d

up-no-daemon: touch-history ## Bring up all containers
	${DOCKER_COMPOSE_EXECUTABLE} up

attach: touch-history ## Attach to a running mediaviewer container
	docker attach $$(docker ps -qf name=mediaviewer_mediaviewer)

live-shell: up ## Open a shell in a mediaviewer container
	${DOCKER_COMPOSE_EXECUTABLE} exec mediaviewer /bin/bash

shell: touch-history ## Open a shell in a mediaviewer container
	${DOCKER_COMPOSE_EXECUTABLE} run --rm mediaviewer /bin/bash

db-shell: db-up ## Open a shell in a mediaviewer container
	${DOCKER_COMPOSE_EXECUTABLE} exec postgres /bin/bash

db-up:
	${DOCKER_COMPOSE_EXECUTABLE} up -d --wait postgres

pytest: db-up ## Run tests
	${RUN_TEST_COMMAND} pytest -n 4 mediaviewer

bandit: ## Run bandit tests
	uv run --locked --python 3.14 bandit -x mediaviewer/tests -r mediaviewer mysite manage.py gunicorn.conf.py pdbrc.py

check-migrations: db-up ## Check for missing migrations
	${RUN_TEST_COMMAND} python manage.py makemigrations --check

tests: check-migrations pytest bandit ## Run all tests

stop-all-but-db: ## Bring all containers down except postgres
	${DOCKER_COMPOSE_EXECUTABLE} down
	${DOCKER_COMPOSE_EXECUTABLE} up -d postgres

down: ## Bring all containers down
	${DOCKER_COMPOSE_EXECUTABLE} down --remove-orphans

clear: ## Bring down containers and clear all volumes
	${DOCKER_COMPOSE_EXECUTABLE} down --remove-orphans -v

static: ## Install static files
	yarn install

push: build ## Push image to docker hub
	docker push kyokley/mediaviewer

publish: push ## Alias for push

autoformat:
	${DOCKER_COMPOSE_EXECUTABLE} run --rm --no-deps mediaviewer black .
	${DOCKER_COMPOSE_EXECUTABLE} run --rm --no-deps mediaviewer isort .

touch-history:
	@touch .mv.history
