# commonplace
<90's Under Construction Gif />

Icons from:  https://systemuicons.com/

## Deploying

Always deploy with both compose files:

    docker compose -f docker-compose.yml -f docker-compose.mini.yml up -d --build

The mini override pins the Mongo image version the data volume
was created with. Deploying with only `docker-compose.yml` can
start an incompatible Mongo against the existing volume and take
the database down. Never drop the override, including for a
single-service rebuild.
