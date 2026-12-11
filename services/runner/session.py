"""Combine ordered evidence across private HTTP fixtures and per-run native sandboxes."""
import secrets

import native_stripe
import native_supabase
from twins import Twins

NATIVE = {'stripe': (native_stripe.metadata, native_stripe.Stripe),
          'supabase': (native_supabase.metadata, native_supabase.Supabase)}


class Session:
    def __init__(self, owner=None):
        self.owner = owner
        self.twins = Twins()
        self.adapters = {}
        self.sealed = self.started = False
        self.statuses = []
        self.database = None

    def catalog(self):
        return {**self.twins.catalog(), **{name:describe() for name,(describe, _) in NATIVE.items()}}

    def begin(self, seed):
        if self.started or not isinstance(seed,dict) or not seed or set(seed)-self.catalog().keys():
            raise ValueError('Invalid service selection')
        self.started = True
        regular = {name:values for name,values in seed.items() if name not in NATIVE}
        session = self.twins.begin(regular) if regular else {'id':secrets.token_hex(16)}
        for name in seed.keys() & NATIVE.keys():
            instance = NATIVE[name][1](self.owner)
            if name=='supabase':
                instance.rpc = self.database
            self.adapters[name] = instance
            instance.begin(seed[name])
        return session

    def call(self, req):
        if not self.started or self.sealed:
            raise ValueError('No open session')
        name = req['service']
        if name in self.adapters:
            result = self.adapters[name].call(req)
        else:
            result = self.twins.call(req)
        self.statuses.append([name,req['method'],req['path'].split('?')[0],result[0]])
        return result

    def finish(self):
        if not self.started or self.sealed:
            raise ValueError('No open session')
        self.sealed = True
        evidence = self.twins.finish() if self.twins.record else dict(initial={},final={},events=[])
        if not self.adapters:
            return evidence
        events = iter(evidence['events'])
        streams = {}
        for name,instance in self.adapters.items():
            evidence['initial'][name] = instance.initial
            evidence['final'][name] = instance.snapshot()
            streams[name] = iter(instance.events)
        # Dispatch is serialized by the job lock. Preserve cross-service order
        # without relying on timestamps from two independent clocks.
        ordered = []
        for index,(name,method,path,status) in enumerate(self.statuses,1):
            event = next(streams.get(name,events),None)
            if not event or event['service']!=name or event['entry']['status']!=status or event['entry']['method']!=method:
                raise RuntimeError('Service evidence mismatch')
            ordered.append(dict(event,seq=index))
        if any(next(it,None) is not None for it in [events,*streams.values()]):
            raise RuntimeError('Unexpected service evidence')
        evidence['events'] = ordered
        return evidence

    def destroy(self):
        error, external = None, {}
        for name, instance in self.adapters.items():
            try:
                external[name] = instance.destroy()
            except Exception as exc:
                error = error or exc
        result = self.twins.destroy()
        if error is not None:
            raise error
        if external:
            return {**(result or {}),'native':external}
        return result
