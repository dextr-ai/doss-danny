---
id: wifi
title: "WiFi"
order: 7
editable: true
sample: true
depends_on: [facts.wifi.network, facts.wifi.password, facts.wifi.coverage]
---
# WiFi

- **Network:** {{facts.wifi.network}}
- **Password:** {{facts.wifi.password}}
- **Coverage:** {{facts.wifi.coverage}}.
