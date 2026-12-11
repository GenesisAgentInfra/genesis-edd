"""Combine ordered evidence across private HTTP fixtures and per-run native sandboxes."""
import secrets

import native_stripe
import native_supabase
import native_unstructured
import native_documenso
from twins import Twins

NATIVE = {'stripe': (native_stripe.metadata, native_stripe.Stripe),
          'supabase': (native_supabase.metadata, native_supabase.Supabase),
          'unstructured': (native_unstructured.metadata, native_unstructured.Unstructured),
          'documenso': (native_documenso.metadata, native_documenso.Documenso)}


class Session:
    def __init__(self, owner=None):
        self.owner = owner
        self.twins = Twins()
        self.adapters = {}
        self.sealed = self.started = False
        self.statuses = []
        self.cleanup = {}
        self.database = None
        self.document = None
        self.documenso = None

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
            if name=='unstructured':
                instance.rpc = self.document
            if name=='documenso':
                instance.rpc = self.documenso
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
                external[name] = {'verified':False}
                error = error or exc
        try:
            result = self.twins.destroy()
        except Exception as exc:
            result = {'deleted':False}
            error = error or exc
        self.cleanup = {**(result or {}),'native':external} if external else result
        if error is not None:
            raise error
        return self.cleanup
