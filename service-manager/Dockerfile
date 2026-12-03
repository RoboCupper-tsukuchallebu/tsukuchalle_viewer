FROM docker:27.5.1-cli AS dockercli
FROM python:3.12-slim
COPY --from=dockercli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=dockercli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
WORKDIR /app
COPY manager.py nav_config.py saved_maps.py nav_config_items.json services.json ./
CMD ["python", "-u", "manager.py"]
