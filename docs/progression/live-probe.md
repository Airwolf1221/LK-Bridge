# Live probe steps

Run after deploying S2, with a write-scope bridge connection to **Arkona** and approval for **one new page** under **[NAV] Working**. Every write below targets that page. Start with `PROGRESSION_LEDGER_FORMAT=code` and `SYSTEM_STATISTICS_GROUP_WRITE=false`. Tool examples use the project name `Arkona`; use its configured selector if it differs. Fill angle-bracketed values from the preceding tool results. Wait for queued jobs with `bridge_job_status` and check that a write reports `verified: true` before continuing.

## Create the probe page

```text
browse_repository_tree {"project":"Arkona","path":"[NAV] Working","depth":1}
list_templates {"project":"Arkona"}
create_resource {"project":"Arkona","name":"S2 Native Progression Probe","template":"<registered System template ID>","parent":"<Working ID>","status":"working","plainCreate":{"reason":"Owner-approved isolated S2 live probe"}}
get_resource {"project":"Arkona","resource":"<probe page ID>"}
```

Use the registered **AI Character System Build** template from the template list. Confirm the page's parent is Working and its `templateId` is the registered System template. Record the page ID. Use that same page for all steps below.

## A. Round-trip both ledger events

```text
create_document {"project":"Arkona","page":"<probe page ID>","name":"System Ledger","type":"page"}
append_system_ledger {"project":"Arkona","resource":"<probe page ID>","event":{"eventId":"s2-probe-create","type":"core.create","kumikanDate":"Camue 1st, 4A 100","inputs":{"race":"human"},"attestations":[],"seq":"1","prevHash":null,"stateDigest":"b0b27ff8f447a418f6e6a2dd6529d2d7bbae783ab26b62950ccaa94ae8251837"}}
append_system_ledger {"project":"Arkona","resource":"<probe page ID>","event":{"eventId":"s2-probe-adult","type":"core.adulthood","kumikanDate":"Camue 1st, 4A 118","inputs":{"STR":"3","AGI":"2","END":"2","INT":"0","MND":"0"},"attestations":[{"requirement":"biological adulthood","decidedBy":"owner","evidence":["S2 probe fixture"]}],"seq":"2","prevHash":"a2744718c98c9d478b5a315bf8da21c12c7d0d50883185f345f20adf1f0bd552","stateDigest":"e6af836d8a4cb3117bd74b6bf23b181931bf9eb9014b29837c3fcfd94aeeed9f"}}
read_system_ledger {"project":"Arkona","resource":"<probe page ID>"}
read_document {"project":"Arkona","resource":"<probe page ID>","document":"System Ledger","format":"json"}
read_document {"project":"Arkona","resource":"<probe page ID>","document":"System Ledger"}
```

Both appends return `status: written` and `verified: true`. The ledger read returns `format: code`, `valid: true`, two events in sequence and no issues. The raw read shows two callouts, each containing one summary paragraph and one `code` block with `language: json`. Confirm that neither tree contains an `unsupported` block and that Markdown shows both JSON fences. If the round trip fails, record what LegendKeeper stored and select `table` for an empty ledger before enabling production use.

## B. Remove and re-add AP

```text
get_resource {"project":"Arkona","resource":"<probe page ID>"}
set_meter {"project":"Arkona","resource":"<probe page ID>","propertyId":"<System Pools property ID>","propertyVersion":"<initial propertyVersion>","edit":{"operation":"remove","itemId":"<AP item ID>"}}
get_resource {"project":"Arkona","resource":"<probe page ID>"}
set_meter {"project":"Arkona","resource":"<probe page ID>","propertyId":"<System Pools property ID>","propertyVersion":"<propertyVersion after removal>","edit":{"operation":"add","itemId":"<AP item ID>","name":"AP","position":1,"current":0,"max":1}}
get_resource {"project":"Arkona","resource":"<probe page ID>"}
```

Use AP's original zero-based order in place of `1` if its position differs. Likewise use the starting current and maximum if they differ from `0` and `1`. Confirm both writes verify. Compare AP's id, name, icon, colour, rating icon, order and values to the fresh template instance before removal. Compare every sibling item and the mode and display flags as well.

## C. Probe one whole-group write

On the dashboard Settings page, temporarily set **Write System Statistics as a group** to On. Choose two existing rows with different values from those in the call. The example uses `STR` and `AGI`.

```text
get_resource {"project":"Arkona","resource":"<probe page ID>"}
lk_api_read {"project":"Arkona","operationId":"getProperty","params":{"path":{"resourceId":"<probe page ID>","propertyId":"<System Statistics property ID>"}},"detail":"full"}
set_facts {"project":"Arkona","page":"<probe page ID>","property":"System Statistics","propertyVersions":{"<System Statistics property ID>":"<propertyVersion>"},"facts":{"STR":"12","AGI":"13"},"lastMajorRevision":"skip","dryRun":true}
set_facts {"project":"Arkona","page":"<probe page ID>","property":"System Statistics","propertyVersions":{"<System Statistics property ID>":"<propertyVersion>"},"facts":{"STR":"12","AGI":"13"},"lastMajorRevision":"skip"}
get_resource {"project":"Arkona","resource":"<probe page ID>"}
lk_api_read {"project":"Arkona","operationId":"getProperty","params":{"path":{"resourceId":"<probe page ID>","propertyId":"<System Statistics property ID>"}},"detail":"full"}
bridge_journal_lookup {"project":"Arkona","jobId":"<set_facts job ID>"}
```

Use the same two test changes for the dry run and the write. The dry run lists one System Statistics write. The job verifies that the changes held, and the journal lists exactly one `updateProperty` for the group. Compare all row IDs and ranks to the first read. Compare the untouched rows’ raw content runs, including formatting, in the two full property reads. Turn the setting off after recording the result.

## D. Read Hidden with and without reveal

```text
create_document {"project":"Arkona","page":"<probe page ID>","name":"Hidden","type":"page"}
get_resource {"project":"Arkona","resource":"<probe page ID>"}
lk_api_write {"project":"Arkona","operationId":"insertBlock","params":{"path":{"resourceId":"<probe page ID>","documentId":"<Hidden document ID>"},"body":{"block":{"kind":"paragraph","content":[{"text":"S2 hidden probe marker."}]}}}}
read_document {"project":"Arkona","resource":"<probe page ID>","document":"Hidden"}
read_document {"project":"Arkona","resource":"<probe page ID>","document":"Hidden","reveal":true}
```

`get_resource` and the first read give the name and `hidden: true` with no body. The explicit reveal contains `S2 hidden probe marker.` and adds a `read_document.reveal` entry to the dashboard audit log for that document. The insert job obtains the document version and sends `If-Match` automatically.
