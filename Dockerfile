FROM quay.io/jupyter/scipy-notebook:latest
USER root
RUN apt-get update && apt-get install -y --no-install-recommends nodejs npm && rm -rf /var/lib/apt/lists/*
USER ${NB_UID}
COPY --chown=${NB_UID}:${NB_GID} work/quant_lab /home/jovyan/work/quant_lab
RUN rm -rf /home/jovyan/work/quant_lab/frontend/node_modules /home/jovyan/work/quant_lab/frontend/dist \
           /home/jovyan/work/quant_lab/.state \
 && mkdir -p /home/jovyan/work/data \
 && cd /home/jovyan/work/quant_lab && ./install_extension.sh
ENV QUANTLAB_DATA_DIR=/home/jovyan/work/data
WORKDIR /home/jovyan/work
CMD ["start-notebook.py", "--ServerApp.root_dir=/home/jovyan/work", \
     "--ServerApp.default_url=/quant-lab/", "--LabApp.default_url=/quant-lab/"]
