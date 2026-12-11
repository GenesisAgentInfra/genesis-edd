# Hosted Genesis runner

Run sealed EDD packages with Harbor on disposable InstaBox VMs. The operator
supplies the machine account. Each client receives an expiring Genesis ticket
and the trusted HTTPS origin. See the [run commands](../../skills/run-eval/references/runs.md#instabox).

## Deploy one replica

Deploy this directory with its Dockerfile to the same private Railway
environment as [Twins](../twins/README.md). Use a single replica with a
public HTTPS domain pointing to port 8080. Keep Twins and its database
private. Configure the following variables through the platform secret store.

- `RUNNER_ORIGIN` is the public HTTPS origin without a trailing slash.
- `RUNNER_SIGNING_KEY` is an independent high-entropy secret of at least 32 bytes.
- `INSTABOX_API_KEY` needs machine read, write and delete access. Prefer a
  dedicated workspace. Rotate before expiry.
- `TWINS_URL` is the private Railway origin including port, without a trailing slash.
- `TWINS_CREATE_KEY` references the matching secret on the Twins service.

Check `GET /healthz` for protocol 1. Unauthenticated job requests must return
401. Use the operator command `python issue.py 24` inside the trusted service
to issue a 24-hour JSON profile. Its stdout contains a bearer credential.
Deliver that file privately and install with mode 0600. Never distribute
the signing key. Rotating it invalidates all outstanding tickets.

## Scope and limits

Grant tickets to trusted testers only. A ticket authorizes arbitrary code
inside a fresh VM. The controller accepts one active job and eight starts
per rolling hour per process. State and limits are in memory. A restart
drops pending results. This deployment is intended for a single replica.
The input and output limits are each 32 MiB compressed. Users are responsible
for reviewing project data before upload.

Every attempt has a ten-minute machine deletion deadline and a fifteen-minute
Twins TTL. Normal and failed runs request immediate cleanup and check both
providers. Client interruption does not cancel the server's cleanup. The
broker deletes retrieved results on client acknowledgement and expires
unclaimed results after five minutes. A job in progress may outlive the
client's timeout. Inspect the attempt receipt before retrying.

Generated stand-ins use one main container with an internal network. The runner
checks the private `/v1/catalog` and routes registered services there.
Mismatched routes or a missing required service stop the run. Other stand-ins
retain the package definitions in an isolated process on the VM. No user
package is executed in the controller. The hosted catalog accepts collection
seeds only. Verify any custom provider routes against it before migrating.
