FROM {{image:builder}} AS build
COPY config.php /build/config.php

FROM {{image:app}}
COPY --from=build /build/config.php /srv/app/config.php
