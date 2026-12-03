FROM {{image:builder}} AS build
COPY config.php /build/config.php

FROM {{image:app}}
WORKDIR /srv/app
COPY --from=build /build/config.php /srv/app/config.php
