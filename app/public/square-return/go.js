// Forward Square's answer (query string) to the app's "back from Square" screen.
location.replace('/?pos=1' + (location.search ? '&' + location.search.slice(1) : ''));
