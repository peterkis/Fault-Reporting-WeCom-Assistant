-- B0001 / 00-namespaces

-- Install only inside the locked initialization transaction.

SET LOCAL search_path = pg_catalog;

SET LOCAL check_function_bodies = false;

SET LOCAL standard_conforming_strings = on;

CREATE SCHEMA "bot_reporter";

CREATE SCHEMA "channel";

CREATE SCHEMA "communication";

CREATE SCHEMA "conversation";

CREATE SCHEMA "directory";

CREATE SCHEMA "incident";

CREATE SCHEMA "intake";

CREATE SCHEMA "notification";

CREATE SCHEMA "operations";

CREATE SCHEMA "pilot_ticket";

CREATE SCHEMA "platform";

CREATE SCHEMA "reporter_private";

CREATE SCHEMA "reporter_search";

CREATE SCHEMA "reporter_sync";

CREATE SCHEMA "workbench";

CREATE SCHEMA "workbench_chat";

CREATE SCHEMA "workbench_reporter";

REVOKE ALL ON SCHEMA reporter_private FROM PUBLIC;
