"""Harbor adapter decorator. Keep the selected agent, collect server receipts before grading."""
import os
from harbor.agents.factory import AgentFactory
from harbor.models.trial.config import AgentConfig


def selected():
    name = os.environ['EDD_ADAPTER']
    return AgentFactory.get_agent_class_from_config(AgentConfig(name=name))


class HostedAgent(selected()):
    async def setup(self, environment):
        self.remaining = int(os.environ['EDD_STEPS'])
        cmd = """python3 -c 'import subprocess,time,os
proc=subprocess.Popen(["python3","/opt/edd-bus/transport.py"],stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=open("/tmp/edd-proxy.log","a"),start_new_session=True)
for _ in range(100):
    if proc.poll() is not None: raise RuntimeError("provider proxy failed")
    if os.path.exists("/tmp/edd-proxy.ready"): break
    time.sleep(.025)
else: raise RuntimeError("provider proxy timed out")'"""
        result = await environment.exec(command=cmd,user='root')
        if result.return_code:
            raise RuntimeError('Could not start the per-service HTTP endpoints')
        await super().setup(environment)

    async def run(self,instruction,environment,context):
        result = await super().run(instruction,environment,context)
        self.remaining -= 1
        if not self.remaining:
            import urllib.request
            request = urllib.request.Request(os.environ['EDD_SEAL_URL'],data=b'',headers={'Authorization':os.environ['EDD_SEAL']})
            with urllib.request.urlopen(request,timeout=40) as r:
                if r.status != 204:
                    raise RuntimeError('Failed to seal evidence')
        return result

