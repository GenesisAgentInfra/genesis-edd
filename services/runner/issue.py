"""Issue a client profile on the trusted operator host. Treat stdout as a secret."""
import hashlib
import hmac
import json
import os
import secrets
import sys
import time

if __name__ == '__main__':
    hours = int(sys.argv[1])
    if not 1 <= hours <= 168:
        raise ValueError('Choose a duration between 1 and 168 hours')
    body = str(int(time.time())+hours*3600)+'.'+secrets.token_hex(16)
    signature = hmac.new(os.environ['RUNNER_SIGNING_KEY'].encode(),body.encode(),hashlib.sha256).hexdigest()
    print(json.dumps(dict(url=os.environ['RUNNER_ORIGIN'],ticket=body+'.'+signature)))

