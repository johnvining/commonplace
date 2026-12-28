# commonplace
<90's Under Construction Gif />

Icons from:  https://systemuicons.com/

## Deploying

The tracked compose file reproduces production defaults on its
own, including the Mongo major version the data volume was
created with, restart policies, and healthchecks:

    docker compose up -d --build -V

`-V` renews the anonymous `node_modules` volumes so new
dependencies actually land. Host-only tweaks go in an untracked
override layered on top (see
`docker-compose.override.example.yml`); where such an override
exists, keep passing it on every deploy, including
single-service rebuilds:

    docker compose -f docker-compose.yml -f <host-override>.yml up -d --build -V

Never start an older Mongo major against the existing volume;
upgrading majors is a deliberate migration.
