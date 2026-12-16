"""Collect metadata independently of the application reply, never as a verdict."""
MODEL_READER = None


class RuntimeAgent(ApplicationAgent):
    async def run(self, instruction, environment, context):
        await super().run(instruction, environment, context)
        cmd = shlex.join(['python3', '-I', '-c', MODEL_READER])
        result = await environment.exec(command=cmd, user='root')
        try:
            if result.return_code or not result.stdout or len(result.stdout) > 4096:
                raise ValueError
            data = validated_usage(json.loads(result.stdout))
            if data is None:
                raise ValueError
        except (ValueError, RecursionError):
            raise RuntimeError('runtime: model usage unavailable') from None
        self.logs_dir.mkdir(parents=True, exist_ok=True)
        (self.logs_dir / 'model-usage.json').write_text(json.dumps(data) + '\n')
