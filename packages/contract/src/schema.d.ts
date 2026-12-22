export interface paths {
    "/api/assets/avatars/{card_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Card Avatar */
        get: operations["get_card_avatar_api_assets_avatars__card_id__get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/auth/login": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Auth Login */
        post: operations["auth_login_api_auth_login_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/auth/logout": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Auth Logout */
        post: operations["auth_logout_api_auth_logout_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/auth/status": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Auth Status */
        get: operations["auth_status_api_auth_status_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/backup/export": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Export Backup */
        get: operations["export_backup_api_backup_export_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/backup/info": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Backup Info */
        get: operations["backup_info_api_backup_info_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/characters": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List Cards */
        get: operations["list_cards_api_characters_get"];
        put?: never;
        /** Create Card */
        post: operations["create_card_api_characters_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/characters/import": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Import Card */
        post: operations["import_card_api_characters_import_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/characters/{card_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Update Card */
        put: operations["update_card_api_characters__card_id__put"];
        post?: never;
        /** Delete Card */
        delete: operations["delete_card_api_characters__card_id__delete"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/characters/{card_id}/avatar": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Upload Card Avatar */
        put: operations["upload_card_avatar_api_characters__card_id__avatar_put"];
        post?: never;
        /** Delete Card Avatar */
        delete: operations["delete_card_avatar_api_characters__card_id__avatar_delete"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/characters/{card_id}/export": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Export Card */
        get: operations["export_card_api_characters__card_id__export_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/characters/{card_id}/unpack": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Unpack Card */
        post: operations["unpack_card_api_characters__card_id__unpack_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/health": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Health */
        get: operations["health_api_health_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/import/commit": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Commit Import */
        post: operations["commit_import_api_import_commit_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/import/inspect": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Inspect Import */
        post: operations["inspect_import_api_import_inspect_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/logs": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List Logs */
        get: operations["list_logs_api_logs_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/logs/{log_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Log */
        get: operations["get_log_api_logs__log_id__get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/lorebooks": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List Lorebooks */
        get: operations["list_lorebooks_api_lorebooks_get"];
        put?: never;
        /** Create Lorebook */
        post: operations["create_lorebook_api_lorebooks_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/lorebooks/import": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Import Lorebook */
        post: operations["import_lorebook_api_lorebooks_import_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/lorebooks/{lorebook_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Lorebook */
        get: operations["get_lorebook_api_lorebooks__lorebook_id__get"];
        put?: never;
        post?: never;
        /** Delete Lorebook */
        delete: operations["delete_lorebook_api_lorebooks__lorebook_id__delete"];
        options?: never;
        head?: never;
        /** Patch Lorebook */
        patch: operations["patch_lorebook_api_lorebooks__lorebook_id__patch"];
        trace?: never;
    };
    "/api/lorebooks/{lorebook_id}/entries": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Add Lorebook Entry */
        post: operations["add_lorebook_entry_api_lorebooks__lorebook_id__entries_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/lorebooks/{lorebook_id}/entries/batch-toggle": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Batch Toggle Lorebook Entries */
        put: operations["batch_toggle_lorebook_entries_api_lorebooks__lorebook_id__entries_batch_toggle_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/lorebooks/{lorebook_id}/entries/{entry_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Delete Lorebook Entry */
        delete: operations["delete_lorebook_entry_api_lorebooks__lorebook_id__entries__entry_id__delete"];
        options?: never;
        head?: never;
        /** Update Lorebook Entry */
        patch: operations["update_lorebook_entry_api_lorebooks__lorebook_id__entries__entry_id__patch"];
        trace?: never;
    };
    "/api/lorebooks/{lorebook_id}/export": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Export Lorebook */
        get: operations["export_lorebook_api_lorebooks__lorebook_id__export_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/lorebooks/{lorebook_id}/test": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Test Lorebook */
        post: operations["test_lorebook_api_lorebooks__lorebook_id__test_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/materials": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List Cards */
        get: operations["list_cards_api_materials_get"];
        put?: never;
        /** Create Card */
        post: operations["create_card_api_materials_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/materials/import": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Import Card */
        post: operations["import_card_api_materials_import_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/materials/reorder": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Reorder Cards */
        put: operations["reorder_cards_api_materials_reorder_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/materials/{card_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Update Card */
        put: operations["update_card_api_materials__card_id__put"];
        post?: never;
        /** Delete Card */
        delete: operations["delete_card_api_materials__card_id__delete"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/materials/{card_id}/avatar": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Upload Card Avatar */
        put: operations["upload_card_avatar_api_materials__card_id__avatar_put"];
        post?: never;
        /** Delete Card Avatar */
        delete: operations["delete_card_avatar_api_materials__card_id__avatar_delete"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/materials/{card_id}/export": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Export Card */
        get: operations["export_card_api_materials__card_id__export_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/materials/{card_id}/unpack": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Unpack Card */
        post: operations["unpack_card_api_materials__card_id__unpack_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/presets": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List Presets */
        get: operations["list_presets_api_presets_get"];
        put?: never;
        /** Save Version */
        post: operations["save_version_api_presets_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/presets/fields": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List Fields */
        get: operations["list_fields_api_presets_fields_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/presets/import": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Import Preset */
        post: operations["import_preset_api_presets_import_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/presets/import/st": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Import St */
        post: operations["import_st_api_presets_import_st_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/presets/new": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Create New Preset */
        post: operations["create_new_preset_api_presets_new_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/presets/preview": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Preview Spec */
        post: operations["preview_spec_api_presets_preview_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/presets/{preset_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Preset */
        get: operations["get_preset_api_presets__preset_id__get"];
        put?: never;
        post?: never;
        /** Delete Preset */
        delete: operations["delete_preset_api_presets__preset_id__delete"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/presets/{preset_id}/duplicate": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Duplicate Preset */
        post: operations["duplicate_preset_api_presets__preset_id__duplicate_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/presets/{preset_id}/export/st": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Export Preset St */
        get: operations["export_preset_st_api_presets__preset_id__export_st_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/presets/{preset_id}/preview": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Preview */
        post: operations["preview_api_presets__preset_id__preview_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/presets/{preset_id}/versions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List Versions */
        get: operations["list_versions_api_presets__preset_id__versions_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/providers": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List Providers */
        get: operations["list_providers_api_providers_get"];
        put?: never;
        /** Create Provider */
        post: operations["create_provider_api_providers_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/providers/models": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Probe Models
         * @description List models for a provider that may not exist yet (the add flow).
         */
        post: operations["probe_models_api_providers_models_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/providers/{provider_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Delete Provider */
        delete: operations["delete_provider_api_providers__provider_id__delete"];
        options?: never;
        head?: never;
        /** Patch Provider */
        patch: operations["patch_provider_api_providers__provider_id__patch"];
        trace?: never;
    };
    "/api/providers/{provider_id}/migrate": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Migrate Provider */
        post: operations["migrate_provider_api_providers__provider_id__migrate_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/providers/{provider_id}/models": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Get Models
         * @description Return saved models, or fetch the upstream catalogue without saving it.
         */
        get: operations["get_models_api_providers__provider_id__models_get"];
        /**
         * Update Provider Models
         * @description Save the model selection without changing existing sessions or retained model metadata.
         */
        put: operations["update_provider_models_api_providers__provider_id__models_put"];
        /**
         * Add Provider Models
         * @description Add only the selected models, preserving existing models and the default.
         */
        post: operations["add_provider_models_api_providers__provider_id__models_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/regex-rules": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List Regex Rules */
        get: operations["list_regex_rules_api_regex_rules_get"];
        put?: never;
        /** Create Regex Rule */
        post: operations["create_regex_rule_api_regex_rules_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/regex-rules/export": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Export Regex Rules */
        get: operations["export_regex_rules_api_regex_rules_export_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/regex-rules/folder-toggle": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Toggle Regex Folder */
        put: operations["toggle_regex_folder_api_regex_rules_folder_toggle_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/regex-rules/import": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Import Regex Rules */
        post: operations["import_regex_rules_api_regex_rules_import_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/regex-rules/test": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Test Regex Rules */
        post: operations["test_regex_rules_api_regex_rules_test_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/regex-rules/{rule_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Delete Regex Rule */
        delete: operations["delete_regex_rule_api_regex_rules__rule_id__delete"];
        options?: never;
        head?: never;
        /** Patch Regex Rule */
        patch: operations["patch_regex_rule_api_regex_rules__rule_id__patch"];
        trace?: never;
    };
    "/api/sessions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List Sessions */
        get: operations["list_sessions_api_sessions_get"];
        put?: never;
        /** Create Session */
        post: operations["create_session_api_sessions_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/bulk-delete": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Bulk Delete Sessions */
        post: operations["bulk_delete_sessions_api_sessions_bulk_delete_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/import": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Import Session */
        post: operations["import_session_api_sessions_import_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/search": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Search Sessions */
        get: operations["search_sessions_api_sessions_search_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Session */
        get: operations["get_session_api_sessions__session_id__get"];
        put?: never;
        post?: never;
        /** Delete Session */
        delete: operations["delete_session_api_sessions__session_id__delete"];
        options?: never;
        head?: never;
        /** Patch Session */
        patch: operations["patch_session_api_sessions__session_id__patch"];
        trace?: never;
    };
    "/api/sessions/{session_id}/branch": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Branch Session */
        post: operations["branch_session_api_sessions__session_id__branch_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/characters": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Put Session Characters */
        put: operations["put_session_characters_api_sessions__session_id__characters_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/chat": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Chat */
        post: operations["chat_api_sessions__session_id__chat_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/context/chunks/{chunk_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Delete Summary Chunk */
        delete: operations["delete_summary_chunk_api_sessions__session_id__context_chunks__chunk_id__delete"];
        options?: never;
        head?: never;
        /** Patch Summary Chunk */
        patch: operations["patch_summary_chunk_api_sessions__session_id__context_chunks__chunk_id__patch"];
        trace?: never;
    };
    "/api/sessions/{session_id}/context/chunks/{chunk_id}/archive/commit": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Commit Chunk Archive */
        post: operations["commit_chunk_archive_api_sessions__session_id__context_chunks__chunk_id__archive_commit_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/context/chunks/{chunk_id}/archive/preview": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Preview Chunk Archive */
        post: operations["preview_chunk_archive_api_sessions__session_id__context_chunks__chunk_id__archive_preview_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/context/chunks/{chunk_id}/recompute": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Recompute Summary Chunk */
        post: operations["recompute_summary_chunk_api_sessions__session_id__context_chunks__chunk_id__recompute_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/context/messages": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Context Messages */
        get: operations["context_messages_api_sessions__session_id__context_messages_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/context/messages/{message_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /** Patch Document Message */
        patch: operations["patch_document_message_api_sessions__session_id__context_messages__message_id__patch"];
        trace?: never;
    };
    "/api/sessions/{session_id}/context/preview": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Context Preview */
        post: operations["context_preview_api_sessions__session_id__context_preview_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/context/summarize": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Summarize */
        post: operations["summarize_api_sessions__session_id__context_summarize_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/context/summarize/stop": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Stop Summary */
        post: operations["stop_summary_api_sessions__session_id__context_summarize_stop_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/context/summary-history/{snapshot_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Delete Summary Snapshot */
        delete: operations["delete_summary_snapshot_api_sessions__session_id__context_summary_history__snapshot_id__delete"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/context/summary-history/{snapshot_id}/restore": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Restore Summary Snapshot */
        post: operations["restore_summary_snapshot_api_sessions__session_id__context_summary_history__snapshot_id__restore_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/continue": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Continue Reply */
        post: operations["continue_reply_api_sessions__session_id__continue_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/duplicate": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Duplicate Session */
        post: operations["duplicate_session_api_sessions__session_id__duplicate_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/export": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Export Session */
        get: operations["export_session_api_sessions__session_id__export_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/greeting": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Switch Session Greeting */
        put: operations["switch_session_greeting_api_sessions__session_id__greeting_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/impersonate": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Impersonate */
        post: operations["impersonate_api_sessions__session_id__impersonate_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/lorebooks": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Session Lorebooks */
        get: operations["get_session_lorebooks_api_sessions__session_id__lorebooks_get"];
        /** Put Session Lorebooks */
        put: operations["put_session_lorebooks_api_sessions__session_id__lorebooks_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/materials": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Put Session Materials */
        put: operations["put_session_materials_api_sessions__session_id__materials_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/messages": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List Messages */
        get: operations["list_messages_api_sessions__session_id__messages_get"];
        put?: never;
        post?: never;
        /** Clear Messages */
        delete: operations["clear_messages_api_sessions__session_id__messages_delete"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/messages/{message_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Delete Message */
        delete: operations["delete_message_api_sessions__session_id__messages__message_id__delete"];
        options?: never;
        head?: never;
        /** Patch Message */
        patch: operations["patch_message_api_sessions__session_id__messages__message_id__patch"];
        trace?: never;
    };
    "/api/sessions/{session_id}/preset": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Session Preset */
        get: operations["get_session_preset_api_sessions__session_id__preset_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/preset/freeze": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Retry Legacy Freeze */
        post: operations["retry_legacy_freeze_api_sessions__session_id__preset_freeze_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/preset/sync": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Session Preset Sync */
        get: operations["get_session_preset_sync_api_sessions__session_id__preset_sync_get"];
        put?: never;
        /** Sync Session Preset */
        post: operations["sync_session_preset_api_sessions__session_id__preset_sync_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/regenerate": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Regenerate */
        post: operations["regenerate_api_sessions__session_id__regenerate_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/replace": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Apply Session Replace */
        post: operations["apply_session_replace_api_sessions__session_id__replace_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/replace/preview": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Preview Session Replace */
        post: operations["preview_session_replace_api_sessions__session_id__replace_preview_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/runs": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List Runs */
        get: operations["list_runs_api_sessions__session_id__runs_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/runs/{run_id}/events": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Resume */
        get: operations["resume_api_sessions__session_id__runs__run_id__events_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/runs/{run_id}/trace": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Trace */
        get: operations["get_trace_api_sessions__session_id__runs__run_id__trace_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/runs/{run_id}/trace/{event_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Trace Event */
        get: operations["get_trace_event_api_sessions__session_id__runs__run_id__trace__event_id__get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/stop": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Stop */
        post: operations["stop_api_sessions__session_id__stop_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/variables": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Session Variables */
        get: operations["get_session_variables_api_sessions__session_id__variables_get"];
        /** Put Session Variables */
        put: operations["put_session_variables_api_sessions__session_id__variables_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sessions/{session_id}/variables/restore": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Restore Session Variables */
        post: operations["restore_session_variables_api_sessions__session_id__variables_restore_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/settings/identity": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Identity */
        get: operations["get_identity_api_settings_identity_get"];
        /** Put Identity */
        put: operations["put_identity_api_settings_identity_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/settings/macro-hints": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Macro Hints */
        get: operations["get_macro_hints_api_settings_macro_hints_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/settings/macros": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Macros */
        get: operations["get_macros_api_settings_macros_get"];
        /** Put Macros */
        put: operations["put_macros_api_settings_macros_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/settings/preferences": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Preferences */
        get: operations["get_preferences_api_settings_preferences_get"];
        /** Put Preferences */
        put: operations["put_preferences_api_settings_preferences_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        /** AuthLoginIn */
        AuthLoginIn: {
            /** Password */
            password: string;
        };
        /** AuthLoginOut */
        AuthLoginOut: {
            /** Authenticated */
            authenticated: boolean;
            /** Expires At */
            expires_at?: number | null;
            /** Token */
            token?: string | null;
        };
        /** AuthStatusOut */
        AuthStatusOut: {
            /** Auth Enabled */
            auth_enabled: boolean;
            /** Authenticated */
            authenticated: boolean;
        };
        /** BackupInfoOut */
        BackupInfoOut: {
            /**
             * Auth Enabled
             * @default false
             */
            auth_enabled: boolean;
            /** Avatar Files Count */
            avatar_files_count: number;
            /** Counts */
            counts?: {
                [key: string]: number;
            };
            /** Db Size Bytes */
            db_size_bytes: number;
            /** Schema Version */
            schema_version: number;
            /**
             * Wal Size Bytes
             * @default 0
             */
            wal_size_bytes: number;
        };
        /** CharacterCardIn */
        CharacterCardIn: {
            /** Card Data */
            card_data?: {
                [key: string]: unknown;
            } | null;
            /** Card Spec */
            card_spec?: ("native" | "chara_card_v1" | "chara_card_v2" | "chara_card_v3") | null;
            /**
             * Content
             * @default
             */
            content: string;
            /**
             * Kind
             * @default character
             * @enum {string}
             */
            kind: "character" | "world_background" | "writing_style" | "guidance";
            /** Name */
            name: string;
            /** Tags */
            tags?: string[];
        };
        /** CharacterCardList */
        CharacterCardList: {
            /** Items */
            items: components["schemas"]["CharacterCardOut"][];
        };
        /** CharacterCardOut */
        CharacterCardOut: {
            /** Avatar Url */
            avatar_url?: string | null;
            /** Card Data */
            card_data?: {
                [key: string]: unknown;
            } | null;
            /** Card Spec */
            card_spec?: ("native" | "chara_card_v1" | "chara_card_v2" | "chara_card_v3") | null;
            /** Content */
            content: string;
            /** Created At */
            created_at: number;
            /**
             * Embedded Regex Count
             * @default 0
             */
            embedded_regex_count: number;
            /** Greetings */
            greetings?: components["schemas"]["GreetingItemOut"][];
            /**
             * Has Embedded Worldbook
             * @default false
             */
            has_embedded_worldbook: boolean;
            /** Id */
            id: string;
            /**
             * Kind
             * @default character
             * @enum {string}
             */
            kind: "character" | "world_background" | "writing_style" | "guidance";
            /** Linked Lorebook Id */
            linked_lorebook_id?: string | null;
            /**
             * Linked Regex Count
             * @default 0
             */
            linked_regex_count: number;
            /** Name */
            name: string;
            /** Revision */
            revision: number;
            /**
             * Sort Order
             * @default 0
             */
            sort_order: number;
            /** Tags */
            tags?: string[];
            /** Updated At */
            updated_at: number;
        };
        /** CharacterCardUpdate */
        CharacterCardUpdate: {
            /** Card Data */
            card_data?: {
                [key: string]: unknown;
            } | null;
            /** Card Spec */
            card_spec?: ("native" | "chara_card_v1" | "chara_card_v2" | "chara_card_v3") | null;
            /**
             * Content
             * @default
             */
            content: string;
            /** Expected Revision */
            expected_revision: number;
            /**
             * Kind
             * @default character
             * @enum {string}
             */
            kind: "character" | "world_background" | "writing_style" | "guidance";
            /** Name */
            name: string;
            /** Tags */
            tags?: string[];
        };
        /** CharacterEntry */
        CharacterEntry: {
            /**
             * Name
             * @default
             */
            name: string;
            /**
             * Profile
             * @default
             */
            profile: string;
        };
        /** CharacterUnpackIn */
        CharacterUnpackIn: {
            /**
             * Replace Existing
             * @default false
             */
            replace_existing: boolean;
        };
        /** CharacterUnpackOut */
        CharacterUnpackOut: {
            /**
             * Lorebook Entries
             * @default 0
             */
            lorebook_entries: number;
            /** Lorebook Id */
            lorebook_id?: string | null;
            /**
             * Regex Rules Count
             * @default 0
             */
            regex_rules_count: number;
        };
        /** ChatIn */
        ChatIn: {
            /**
             * Direction
             * @default
             */
            direction: string;
            /** Request Id */
            request_id?: string;
            /** Retry Of */
            retry_of?: string | null;
            /**
             * Text
             * @default
             */
            text: string;
        };
        /** ChunkArchiveCommitIn */
        ChunkArchiveCommitIn: {
            /** Entries */
            entries?: components["schemas"]["LoreMemoryDraftEntry"][];
            /**
             * Mark Archived
             * @default true
             */
            mark_archived: boolean;
            /**
             * Update Outline
             * @default true
             */
            update_outline: boolean;
        };
        /** ChunkArchiveCommitOut */
        ChunkArchiveCommitOut: {
            /** Created Entry Ids */
            created_entry_ids?: string[];
            /** Lorebook Id */
            lorebook_id?: string | null;
            /**
             * Outline Updated
             * @default false
             */
            outline_updated: boolean;
            session: components["schemas"]["SessionOut"];
        };
        /** ChunkArchivePreviewIn */
        ChunkArchivePreviewIn: {
            /**
             * Split Topics
             * @default false
             */
            split_topics: boolean;
        };
        /** ChunkArchivePreviewOut */
        ChunkArchivePreviewOut: {
            /** Chunk Id */
            chunk_id: string;
            /** Entries */
            entries?: components["schemas"]["LoreMemoryDraftEntry"][];
            /** Memory Lorebook Id */
            memory_lorebook_id?: string | null;
            /**
             * Split Topics
             * @default false
             */
            split_topics: boolean;
        };
        /** ContextPreviewIn */
        ContextPreviewIn: {
            /**
             * Direction
             * @default
             */
            direction: string;
            /**
             * Text
             * @default
             */
            text: string;
        };
        /** ContextPreviewOut */
        ContextPreviewOut: {
            /** Context Window */
            context_window?: number | null;
            /** Exceeds Limit */
            exceeds_limit: boolean;
            /** Input Tokens Estimate */
            input_tokens_estimate: number;
            /** Message Count */
            message_count: number;
            /** Output Reserve */
            output_reserve: number;
        };
        /** ContextSettings */
        ContextSettings: {
            /** Auto Summarize */
            auto_summarize?: boolean | null;
            /** Auto Summarize Token Ratio */
            auto_summarize_token_ratio?: number | null;
            /** Auto Summarize Turns */
            auto_summarize_turns?: number | null;
            /** Context Window */
            context_window?: number | null;
            /** Max Turns */
            max_turns?: number | null;
            /** Output Reserve */
            output_reserve?: number | null;
            /**
             * Summary
             * @default
             */
            summary: string;
            /** Summary Active Chunks */
            summary_active_chunks?: number | null;
            /** Summary Auto Archive */
            summary_auto_archive?: boolean | null;
            /** Summary Auto Retry Limit */
            summary_auto_retry_limit?: number | null;
            /** Summary Chunk Turns */
            summary_chunk_turns?: number | null;
            /** Summary Chunks */
            summary_chunks?: components["schemas"]["SummaryChunk"][];
            /** Summary Context Chunks */
            summary_context_chunks?: number | null;
            /** Summary History */
            summary_history?: components["schemas"]["SummarySnapshot"][];
            /** Summary Inject Depth */
            summary_inject_depth?: number | null;
            /** Summary Inject Position */
            summary_inject_position?: ("history_top" | "before_char" | "after_char" | "depth") | null;
            /** Summary Inject Role */
            summary_inject_role?: ("system" | "user" | "assistant") | null;
            /**
             * Summary Inject Template
             * @default
             */
            summary_inject_template: string;
            /** Summary Keep Turns */
            summary_keep_turns?: number | null;
            /**
             * Summary Locked
             * @default false
             */
            summary_locked: boolean;
            /** Summary Max Tokens */
            summary_max_tokens?: number | null;
            /** Summary Memory Lorebook Id */
            summary_memory_lorebook_id?: string | null;
            /** Summary Memory Token Budget */
            summary_memory_token_budget?: number | null;
            /** Summary Mode */
            summary_mode?: ("rolling" | "layered") | null;
            /** Summary Model */
            summary_model?: string | null;
            /**
             * Summary Prompt
             * @default
             */
            summary_prompt: string;
            /** Summary Protocol */
            summary_protocol?: ("tool" | "plain") | null;
            /** Summary Provider Id */
            summary_provider_id?: string | null;
            /** Summary Scan Lorebooks */
            summary_scan_lorebooks?: boolean | null;
            /** Summary Temperature */
            summary_temperature?: number | null;
            /**
             * Summary Through Seq
             * @default 0
             */
            summary_through_seq: number;
        };
        /** ContinueIn */
        ContinueIn: {
            /**
             * Instruction
             * @default
             */
            instruction: string;
            /** Message Id */
            message_id: string;
            /** Request Id */
            request_id?: string;
        };
        /** CreatePresetIn */
        CreatePresetIn: {
            /** Name */
            name: string;
        };
        /** DocumentMessageOut */
        DocumentMessageOut: {
            /** Content */
            content: string;
            /** Id */
            id: string;
            /** Reply To */
            reply_to?: string | null;
            /** Revision */
            revision: number;
            /** Role */
            role: string;
        };
        /** DocumentMessagePatch */
        DocumentMessagePatch: {
            /** Content */
            content: string;
            /** Expected Content */
            expected_content: string;
        };
        /** DuplicateIn */
        DuplicateIn: {
            /** Name */
            name?: string | null;
        };
        /** FillSlot */
        FillSlot: {
            /** Available */
            available: boolean;
            /** Reason */
            reason: string;
        };
        /** FrozenPresetInfo */
        FrozenPresetInfo: {
            /** Digest */
            digest: string;
            /** Frozen At */
            frozen_at: string;
            /** Id */
            id?: string | null;
            /** Model */
            model: string;
            /** Name */
            name: string;
            /** Origin */
            origin: string;
            /** Seed */
            seed: number;
            /** Version */
            version: number;
            /** Warnings */
            warnings?: string[];
        };
        /** GreetingItemOut */
        GreetingItemOut: {
            /** Index */
            index: number;
            /** Label */
            label: string;
            /** Text */
            text: string;
        };
        /** GreetingOptionOut */
        GreetingOptionOut: {
            /** Card Id */
            card_id: string;
            /** Card Name */
            card_name: string;
            /** Index */
            index: number;
            /** Label */
            label: string;
            /**
             * Preview
             * @default
             */
            preview: string;
        };
        /** HTTPValidationError */
        HTTPValidationError: {
            /** Detail */
            detail?: components["schemas"]["ValidationError"][];
        };
        /** IdentityIn */
        IdentityIn: {
            /** Characters */
            characters?: components["schemas"]["CharacterEntry"][];
            /**
             * User Name
             * @default
             */
            user_name: string;
        };
        /** IdentityOut */
        IdentityOut: {
            /** Char Names */
            char_names: string[];
            /** Characters */
            characters: components["schemas"]["CharacterEntry"][];
            /** User Name */
            user_name: string;
        };
        /** ImpersonateIn */
        ImpersonateIn: {
            /**
             * Instruction
             * @default
             */
            instruction: string;
        };
        /** ImpersonateOut */
        ImpersonateOut: {
            /** Content */
            content: string;
            /**
             * Latency Ms
             * @default 0
             */
            latency_ms: number;
            /** Reasoning */
            reasoning?: string | null;
        };
        /** ImportCommitOut */
        ImportCommitOut: {
            /** Details */
            details?: {
                [key: string]: unknown;
            };
            /** Id */
            id: string;
            /** Kind */
            kind: string;
            /** Name */
            name: string;
            /** Route */
            route: string;
        };
        /** ImportInspectOut */
        ImportInspectOut: {
            /** Compatibility */
            compatibility?: string[];
            /** Kind */
            kind: string;
            /** Label */
            label: string;
            /** Name */
            name: string;
            /** Summary */
            summary?: {
                [key: string]: unknown;
            };
            /** Warnings */
            warnings?: string[];
        };
        /**
         * LogDetail
         * @description Inspector: the exact payload that went out, plus the assembly report.
         */
        LogDetail: {
            /** Assemble Report */
            assemble_report?: {
                [key: string]: unknown;
            } | null;
            /** Cached Tokens */
            cached_tokens?: number | null;
            /** Completion Tokens */
            completion_tokens?: number | null;
            /** Created At */
            created_at: number;
            /** Error */
            error?: string | null;
            /** Id */
            id: string;
            /** Kind */
            kind?: string | null;
            /** Latency Ms */
            latency_ms?: number | null;
            /** Prompt Tokens */
            prompt_tokens?: number | null;
            /**
             * Pruned
             * @default false
             */
            pruned: boolean;
            /**
             * Request
             * @default {}
             */
            request: {
                [key: string]: unknown;
            };
            /** Response */
            response?: {
                [key: string]: unknown;
            } | null;
            /** Session Id */
            session_id: string;
            /** Status */
            status?: string | null;
            /** Turn */
            turn: number;
        };
        /** LogList */
        LogList: {
            /** Items */
            items: components["schemas"]["LogOut"][];
        };
        /** LogOut */
        LogOut: {
            /** Cached Tokens */
            cached_tokens?: number | null;
            /** Completion Tokens */
            completion_tokens?: number | null;
            /** Created At */
            created_at: number;
            /** Error */
            error?: string | null;
            /** Id */
            id: string;
            /** Kind */
            kind?: string | null;
            /** Latency Ms */
            latency_ms?: number | null;
            /** Prompt Tokens */
            prompt_tokens?: number | null;
            /**
             * Pruned
             * @default false
             */
            pruned: boolean;
            /** Session Id */
            session_id: string;
            /** Status */
            status?: string | null;
            /** Turn */
            turn: number;
        };
        /** LoreEntryIn */
        LoreEntryIn: {
            /** Case Sensitive */
            case_sensitive?: boolean | null;
            /**
             * Comment
             * @default
             */
            comment: string;
            /**
             * Constant
             * @default false
             */
            constant: boolean;
            /**
             * Content
             * @default
             */
            content: string;
            /**
             * Cooldown
             * @default 0
             */
            cooldown: number;
            /**
             * Delay
             * @default 0
             */
            delay: number;
            /**
             * Delay Until Recursion
             * @default 0
             */
            delay_until_recursion: number;
            /**
             * Depth
             * @default 4
             */
            depth: number;
            /**
             * Enabled
             * @default true
             */
            enabled: boolean;
            /**
             * Exclude Recursion
             * @default false
             */
            exclude_recursion: boolean;
            /**
             * Group
             * @default
             */
            group: string;
            /**
             * Group Weight
             * @default 100
             */
            group_weight: number;
            /** Keys */
            keys?: string[];
            /** Match Whole Words */
            match_whole_words?: boolean | null;
            /**
             * Order
             * @default 100
             */
            order: number;
            /**
             * Outlet Name
             * @default
             */
            outlet_name: string;
            /**
             * Position
             * @default 0
             */
            position: number;
            /**
             * Prevent Recursion
             * @default false
             */
            prevent_recursion: boolean;
            /**
             * Probability
             * @default 100
             */
            probability: number;
            /**
             * Role
             * @default 0
             */
            role: number;
            /** Secondary Keys */
            secondary_keys?: string[];
            /**
             * Selective
             * @default true
             */
            selective: boolean;
            /**
             * Selective Logic
             * @default 0
             */
            selective_logic: number;
            /** Sort Order */
            sort_order?: number | null;
            /**
             * Sticky
             * @default 0
             */
            sticky: number;
            /** Uid */
            uid?: number | null;
            /**
             * Use Probability
             * @default true
             */
            use_probability: boolean;
            /**
             * Use Regex
             * @default false
             */
            use_regex: boolean;
        };
        /** LoreEntryOut */
        LoreEntryOut: {
            /** Case Sensitive */
            case_sensitive?: boolean | null;
            /** Comment */
            comment: string;
            /**
             * Constant
             * @default false
             */
            constant: boolean;
            /** Content */
            content: string;
            /**
             * Cooldown
             * @default 0
             */
            cooldown: number;
            /**
             * Delay
             * @default 0
             */
            delay: number;
            /**
             * Delay Until Recursion
             * @default 0
             */
            delay_until_recursion: number;
            /**
             * Depth
             * @default 4
             */
            depth: number;
            /**
             * Enabled
             * @default true
             */
            enabled: boolean;
            /**
             * Exclude Recursion
             * @default false
             */
            exclude_recursion: boolean;
            /**
             * Group
             * @default
             */
            group: string;
            /**
             * Group Weight
             * @default 100
             */
            group_weight: number;
            /** Id */
            id: string;
            /** Keys */
            keys?: string[];
            /** Lorebook Id */
            lorebook_id: string;
            /** Match Whole Words */
            match_whole_words?: boolean | null;
            /**
             * Order
             * @default 100
             */
            order: number;
            /**
             * Outlet Name
             * @default
             */
            outlet_name: string;
            /**
             * Position
             * @default 0
             */
            position: number;
            /**
             * Prevent Recursion
             * @default false
             */
            prevent_recursion: boolean;
            /**
             * Probability
             * @default 100
             */
            probability: number;
            /**
             * Role
             * @default 0
             */
            role: number;
            /** Secondary Keys */
            secondary_keys?: string[];
            /**
             * Selective
             * @default true
             */
            selective: boolean;
            /**
             * Selective Logic
             * @default 0
             */
            selective_logic: number;
            /**
             * Sort Order
             * @default 0
             */
            sort_order: number;
            /**
             * Sticky
             * @default 0
             */
            sticky: number;
            /** Uid */
            uid: number;
            /**
             * Use Probability
             * @default true
             */
            use_probability: boolean;
            /**
             * Use Regex
             * @default false
             */
            use_regex: boolean;
        };
        /** LoreEntryPatch */
        LoreEntryPatch: {
            /** Case Sensitive */
            case_sensitive?: boolean | null;
            /** Comment */
            comment?: string | null;
            /** Constant */
            constant?: boolean | null;
            /** Content */
            content?: string | null;
            /** Cooldown */
            cooldown?: number | null;
            /** Delay */
            delay?: number | null;
            /** Delay Until Recursion */
            delay_until_recursion?: number | null;
            /** Depth */
            depth?: number | null;
            /** Enabled */
            enabled?: boolean | null;
            /** Exclude Recursion */
            exclude_recursion?: boolean | null;
            /** Group */
            group?: string | null;
            /** Group Weight */
            group_weight?: number | null;
            /** Keys */
            keys?: string[] | null;
            /** Match Whole Words */
            match_whole_words?: boolean | null;
            /** Order */
            order?: number | null;
            /** Outlet Name */
            outlet_name?: string | null;
            /** Position */
            position?: number | null;
            /** Prevent Recursion */
            prevent_recursion?: boolean | null;
            /** Probability */
            probability?: number | null;
            /** Role */
            role?: number | null;
            /** Secondary Keys */
            secondary_keys?: string[] | null;
            /** Selective */
            selective?: boolean | null;
            /** Selective Logic */
            selective_logic?: number | null;
            /** Sort Order */
            sort_order?: number | null;
            /** Sticky */
            sticky?: number | null;
            /** Uid */
            uid?: number | null;
            /** Use Probability */
            use_probability?: boolean | null;
            /** Use Regex */
            use_regex?: boolean | null;
        };
        /** LoreMemoryDraftEntry */
        LoreMemoryDraftEntry: {
            /**
             * Comment
             * @default
             */
            comment: string;
            /**
             * Constant
             * @default false
             */
            constant: boolean;
            /** Content */
            content: string;
            /** Keys */
            keys?: string[];
            /**
             * Order
             * @default 100
             */
            order: number;
            /**
             * Position
             * @default 1
             */
            position: number;
            /** Secondary Keys */
            secondary_keys?: string[];
        };
        /** LorebookConfigModel */
        LorebookConfigModel: {
            /**
             * Case Sensitive
             * @default false
             */
            case_sensitive: boolean;
            /**
             * Include Character Fields
             * @default false
             */
            include_character_fields: boolean;
            /**
             * Match Whole Words
             * @default false
             */
            match_whole_words: boolean;
            /**
             * Max Recursion Steps
             * @default 3
             */
            max_recursion_steps: number;
            /**
             * Recursive Scanning
             * @default true
             */
            recursive_scanning: boolean;
            /**
             * Scan Depth
             * @default 4
             */
            scan_depth: number;
            /**
             * Token Budget
             * @default 2048
             */
            token_budget: number;
        };
        /** LorebookDetailOut */
        LorebookDetailOut: {
            config?: components["schemas"]["LorebookConfigModel"];
            /** Created At */
            created_at: number;
            /**
             * Description
             * @default
             */
            description: string;
            /**
             * Enabled
             * @default true
             */
            enabled: boolean;
            /**
             * Enabled Entry Count
             * @default 0
             */
            enabled_entry_count: number;
            /** Entries */
            entries?: components["schemas"]["LoreEntryOut"][];
            /**
             * Entry Count
             * @default 0
             */
            entry_count: number;
            /** Id */
            id: string;
            /** Name */
            name: string;
            /** Owner Id */
            owner_id?: string | null;
            /**
             * Scope
             * @default global
             */
            scope: string;
            /** Updated At */
            updated_at: number;
        };
        /** LorebookEntriesBatchToggleIn */
        LorebookEntriesBatchToggleIn: {
            /** Enabled */
            enabled: boolean;
        };
        /** LorebookIn */
        LorebookIn: {
            config?: components["schemas"]["LorebookConfigModel"];
            /**
             * Description
             * @default
             */
            description: string;
            /**
             * Enabled
             * @default true
             */
            enabled: boolean;
            /** Entries */
            entries?: components["schemas"]["LoreEntryIn"][];
            /** Name */
            name: string;
            /** Owner Id */
            owner_id?: string | null;
            /**
             * Scope
             * @default global
             * @enum {string}
             */
            scope: "global" | "character" | "persona" | "session";
        };
        /** LorebookListOut */
        LorebookListOut: {
            /** Items */
            items?: components["schemas"]["LorebookSummaryOut"][];
        };
        /** LorebookPatch */
        LorebookPatch: {
            config?: components["schemas"]["LorebookConfigModel"] | null;
            /** Description */
            description?: string | null;
            /** Enabled */
            enabled?: boolean | null;
            /** Name */
            name?: string | null;
            /** Owner Id */
            owner_id?: string | null;
            /** Scope */
            scope?: ("global" | "character" | "persona" | "session") | null;
        };
        /** LorebookSummaryOut */
        LorebookSummaryOut: {
            config?: components["schemas"]["LorebookConfigModel"];
            /** Created At */
            created_at: number;
            /**
             * Description
             * @default
             */
            description: string;
            /**
             * Enabled
             * @default true
             */
            enabled: boolean;
            /**
             * Enabled Entry Count
             * @default 0
             */
            enabled_entry_count: number;
            /**
             * Entry Count
             * @default 0
             */
            entry_count: number;
            /** Id */
            id: string;
            /** Name */
            name: string;
            /** Owner Id */
            owner_id?: string | null;
            /**
             * Scope
             * @default global
             */
            scope: string;
            /** Updated At */
            updated_at: number;
        };
        /** LorebookTestIn */
        LorebookTestIn: {
            /**
             * Char Name
             * @default 助手
             */
            char_name: string;
            /**
             * Current Turn
             * @default 1
             */
            current_turn: number;
            /**
             * Extra Scan Text
             * @default
             */
            extra_scan_text: string;
            /** Messages */
            messages?: {
                [key: string]: string;
            }[];
            /**
             * Seed
             * @default 42
             */
            seed: number;
            /**
             * Text
             * @default
             */
            text: string;
            /**
             * User Name
             * @default 用户
             */
            user_name: string;
        };
        /** LorebookTestOut */
        LorebookTestOut: {
            /** After Char */
            after_char?: string[];
            /** Before Char */
            before_char?: string[];
            /** Depth Injections */
            depth_injections?: {
                [key: string]: unknown;
            }[];
            /** Outlets */
            outlets?: {
                [key: string]: string[];
            };
            /** Trace */
            trace?: {
                [key: string]: unknown;
            };
        };
        /** MacroHint */
        MacroHint: {
            /**
             * Description
             * @default
             */
            description: string;
            /**
             * Example
             * @default
             */
            example: string;
            /** Name */
            name: string;
        };
        /** MacroHintsOut */
        MacroHintsOut: {
            /** Items */
            items?: components["schemas"]["MacroHint"][];
        };
        /** MacrosIn */
        MacrosIn: {
            /** Macros */
            macros?: {
                [key: string]: string;
            };
        };
        /** MacrosOut */
        MacrosOut: {
            /** Macros */
            macros?: {
                [key: string]: string;
            };
        };
        /** MaterialReorderIn */
        MaterialReorderIn: {
            /** Ids */
            ids: string[];
            /**
             * Kind
             * @default guidance
             * @enum {string}
             */
            kind: "character" | "world_background" | "writing_style" | "guidance";
        };
        /** MessageDeletionOut */
        MessageDeletionOut: {
            /** Deleted Message Ids */
            deleted_message_ids: string[];
            /** Deleted Run Ids */
            deleted_run_ids: string[];
            /** Selected Message Id */
            selected_message_id?: string | null;
            /**
             * Summary Invalidated
             * @default false
             */
            summary_invalidated: boolean;
        };
        /** MessageList */
        MessageList: {
            /** Items */
            items: components["schemas"]["MessageOut"][];
        };
        /** MessageOut */
        MessageOut: {
            /** Content */
            content: string;
            /**
             * Context Revision
             * @default 0
             */
            context_revision: number;
            /** Created At */
            created_at: number;
            /**
             * Excluded
             * @default false
             */
            excluded: boolean;
            /** Id */
            id: string;
            /** Meta */
            meta: {
                [key: string]: unknown;
            };
            /** Reply To Id */
            reply_to_id?: string | null;
            /** Role */
            role: string;
            /**
             * Selected
             * @default true
             */
            selected: boolean;
            /** Seq */
            seq: number;
        };
        /** MessagePatch */
        MessagePatch: {
            /** Excluded */
            excluded?: boolean | null;
            /** Selected */
            selected?: boolean | null;
        };
        /** MigrateIn */
        MigrateIn: {
            /** Model */
            model: string;
            /** Target Provider Id */
            target_provider_id: string;
        };
        /** ModelListOut */
        ModelListOut: {
            /** Items */
            items: components["schemas"]["ModelOut"][];
        };
        /** ModelOut */
        ModelOut: {
            /** Display Name */
            display_name?: string | null;
            /** Name */
            name: string;
        };
        /** ModelProbeIn */
        ModelProbeIn: {
            /**
             * Api Key
             * @default
             */
            api_key: string;
            /** Base Url */
            base_url?: string | null;
            /** Headers */
            headers?: {
                [key: string]: string;
            };
            /**
             * Kind
             * @default openai
             */
            kind: string;
            /** Provider Id */
            provider_id?: string | null;
            /** Proxy Url */
            proxy_url?: string | null;
            /**
             * Use System Proxy
             * @default false
             */
            use_system_proxy: boolean;
        };
        /** ModelSelectionIn */
        ModelSelectionIn: {
            /** Models */
            models: string[];
        };
        /** ModelSelectionUpdateIn */
        ModelSelectionUpdateIn: {
            /** Models */
            models: string[];
        };
        /** PreferencesIn */
        PreferencesIn: {
            /** Allow External Media */
            allow_external_media?: boolean | null;
            /** Auto Summarize */
            auto_summarize?: boolean | null;
            /** Auto Summarize Token Ratio */
            auto_summarize_token_ratio?: number | null;
            /** Auto Summarize Turns */
            auto_summarize_turns?: number | null;
            /** Enable Html Render */
            enable_html_render?: boolean | null;
            /** Enable Iframe Sandbox */
            enable_iframe_sandbox?: boolean | null;
            /** Iframe Render Depth */
            iframe_render_depth?: number | null;
            /** Log Retention Turns */
            log_retention_turns?: number | null;
            /** Summary Active Chunks */
            summary_active_chunks?: number | null;
            /** Summary Auto Archive */
            summary_auto_archive?: boolean | null;
            /** Summary Auto Retry Limit */
            summary_auto_retry_limit?: number | null;
            /** Summary Chunk Turns */
            summary_chunk_turns?: number | null;
            /** Summary Context Chunks */
            summary_context_chunks?: number | null;
            /** Summary Inject Depth */
            summary_inject_depth?: number | null;
            /** Summary Inject Position */
            summary_inject_position?: ("history_top" | "before_char" | "after_char" | "depth") | null;
            /** Summary Inject Role */
            summary_inject_role?: ("system" | "user" | "assistant") | null;
            /** Summary Inject Template */
            summary_inject_template?: string | null;
            /** Summary Keep Turns */
            summary_keep_turns?: number | null;
            /** Summary Max Tokens */
            summary_max_tokens?: number | null;
            /** Summary Memory Token Budget */
            summary_memory_token_budget?: number | null;
            /** Summary Mode */
            summary_mode?: ("rolling" | "layered") | null;
            /** Summary Model */
            summary_model?: string | null;
            /** Summary Prompt */
            summary_prompt?: string | null;
            /** Summary Protocol */
            summary_protocol?: ("tool" | "plain") | null;
            /** Summary Provider Id */
            summary_provider_id?: string | null;
            /** Summary Scan Lorebooks */
            summary_scan_lorebooks?: boolean | null;
            /** Summary Temperature */
            summary_temperature?: number | null;
        };
        /** PreferencesOut */
        PreferencesOut: {
            /**
             * Allow External Media
             * @default false
             */
            allow_external_media: boolean;
            /**
             * Auto Summarize
             * @default false
             */
            auto_summarize: boolean;
            /**
             * Auto Summarize Token Ratio
             * @default 0.75
             */
            auto_summarize_token_ratio: number | null;
            /**
             * Auto Summarize Turns
             * @default 8
             */
            auto_summarize_turns: number;
            /**
             * Enable Html Render
             * @default true
             */
            enable_html_render: boolean;
            /**
             * Enable Iframe Sandbox
             * @default true
             */
            enable_iframe_sandbox: boolean;
            /**
             * Iframe Render Depth
             * @default 4
             */
            iframe_render_depth: number;
            /** Log Retention Turns */
            log_retention_turns: number;
            /**
             * Pruned Logs
             * @default 0
             */
            pruned_logs: number;
            /**
             * Summary Active Chunks
             * @default 4
             */
            summary_active_chunks: number;
            /**
             * Summary Auto Archive
             * @default false
             */
            summary_auto_archive: boolean;
            /**
             * Summary Auto Retry Limit
             * @default 3
             */
            summary_auto_retry_limit: number;
            /**
             * Summary Chunk Turns
             * @default 8
             */
            summary_chunk_turns: number;
            /**
             * Summary Context Chunks
             * @default 2
             */
            summary_context_chunks: number;
            /**
             * Summary Inject Depth
             * @default 4
             */
            summary_inject_depth: number;
            /**
             * Summary Inject Position
             * @default history_top
             * @enum {string}
             */
            summary_inject_position: "history_top" | "before_char" | "after_char" | "depth";
            /**
             * Summary Inject Role
             * @default system
             * @enum {string}
             */
            summary_inject_role: "system" | "user" | "assistant";
            /**
             * Summary Inject Template
             * @default
             */
            summary_inject_template: string;
            /**
             * Summary Keep Turns
             * @default 6
             */
            summary_keep_turns: number;
            /** Summary Max Tokens */
            summary_max_tokens?: number | null;
            /**
             * Summary Memory Token Budget
             * @default 2000
             */
            summary_memory_token_budget: number;
            /**
             * Summary Mode
             * @default rolling
             * @enum {string}
             */
            summary_mode: "rolling" | "layered";
            /** Summary Model */
            summary_model?: string | null;
            /**
             * Summary Prompt
             * @default
             */
            summary_prompt: string;
            /** Summary Prompt Templates */
            summary_prompt_templates?: {
                [key: string]: string;
            };
            /**
             * Summary Protocol
             * @default tool
             * @enum {string}
             */
            summary_protocol: "tool" | "plain";
            /** Summary Provider Id */
            summary_provider_id?: string | null;
            /**
             * Summary Scan Lorebooks
             * @default false
             */
            summary_scan_lorebooks: boolean;
            /** Summary Temperature */
            summary_temperature?: number | null;
        };
        /** PresetDetail */
        PresetDetail: {
            /** Created At */
            created_at: number;
            /** Fill Slots */
            fill_slots?: {
                [key: string]: components["schemas"]["FillSlot"];
            };
            /** Fragments */
            fragments: number;
            /** Groups */
            groups: number;
            /** Id */
            id: string;
            /** Import Report */
            import_report?: {
                [key: string]: unknown;
            } | null;
            /** Is Builtin */
            is_builtin: boolean;
            /** Layers */
            layers: number;
            /** Lineage Id */
            lineage_id?: string | null;
            /**
             * Macro Mode
             * @default lenient
             */
            macro_mode: string;
            /** Name */
            name: string;
            /**
             * Protocol
             * @default tool_context
             */
            protocol: string;
            /** Spec */
            spec: {
                [key: string]: unknown;
            };
            /**
             * Stream
             * @default true
             */
            stream: boolean;
            /** Updated At */
            updated_at: number;
            /** Version */
            version: number;
        };
        /** PresetField */
        PresetField: {
            /**
             * Default Content
             * @default
             */
            default_content: string;
            /**
             * Default Frozen
             * @default true
             */
            default_frozen: boolean;
            /** Description */
            description: string;
            /** Label */
            label: string;
            /** Value */
            value: string;
        };
        /** PresetFieldList */
        PresetFieldList: {
            /** Items */
            items: components["schemas"]["PresetField"][];
        };
        /** PresetList */
        PresetList: {
            /** Items */
            items: components["schemas"]["PresetSummary"][];
        };
        /** PresetSummary */
        PresetSummary: {
            /** Created At */
            created_at: number;
            /** Fragments */
            fragments: number;
            /** Groups */
            groups: number;
            /** Id */
            id: string;
            /** Import Report */
            import_report?: {
                [key: string]: unknown;
            } | null;
            /** Is Builtin */
            is_builtin: boolean;
            /** Layers */
            layers: number;
            /** Lineage Id */
            lineage_id?: string | null;
            /**
             * Macro Mode
             * @default lenient
             */
            macro_mode: string;
            /** Name */
            name: string;
            /**
             * Protocol
             * @default tool_context
             */
            protocol: string;
            /**
             * Stream
             * @default true
             */
            stream: boolean;
            /** Updated At */
            updated_at: number;
            /** Version */
            version: number;
        };
        /** PresetSyncChange */
        PresetSyncChange: {
            /** After Content */
            after_content?: string | null;
            /** Before Content */
            before_content?: string | null;
            /**
             * Enabled
             * @default true
             */
            enabled: boolean;
            /**
             * Fill Field
             * @default
             */
            fill_field: string;
            /** Fragment Id */
            fragment_id: string;
            /**
             * Kind
             * @enum {string}
             */
            kind: "added" | "updated" | "removed";
            /** Layer Name */
            layer_name: string;
            /** Name */
            name: string;
            /** Position */
            position: string;
            /** Role */
            role: string;
        };
        /** PresetSyncInfo */
        PresetSyncInfo: {
            /** Preset Id */
            preset_id: string;
            /** Synced At */
            synced_at: string;
            /** Version */
            version: number;
        };
        /** PresetSyncStatusOut */
        PresetSyncStatusOut: {
            /** Changes */
            changes?: components["schemas"]["PresetSyncChange"][];
            /** Current Version */
            current_version?: number | null;
            /** Error */
            error?: string | null;
            /** Has Update */
            has_update: boolean;
            /** Latest Preset Id */
            latest_preset_id?: string | null;
            /** Latest Version */
            latest_version?: number | null;
            /** Synced Version */
            synced_version?: number | null;
        };
        /** PreviewIn */
        PreviewIn: {
            /** History */
            history?: {
                [key: string]: string;
            }[];
            /**
             * Include Traces
             * @default false
             */
            include_traces: boolean;
            /** Overrides */
            overrides?: {
                [key: string]: boolean;
            };
            /**
             * Preview Guidance
             * @default false
             */
            preview_guidance: boolean;
            /** Seed */
            seed?: number | null;
        };
        /** PreviewMessage */
        PreviewMessage: {
            /** Content */
            content: string;
            /** Role */
            role: string;
            /** Source Ids */
            source_ids?: string[];
            /** Sources */
            sources: string[];
            /** Tool Call Id */
            tool_call_id?: string | null;
            /** Tool Calls */
            tool_calls?: {
                [key: string]: unknown;
            }[] | null;
        };
        /** PreviewOut */
        PreviewOut: {
            /** Approx Tokens */
            approx_tokens: number;
            /** Chars */
            chars: number;
            /** Groups */
            groups: number;
            /** Layers */
            layers: number;
            /** Messages */
            messages: components["schemas"]["PreviewMessage"][];
            /** Rendered Fragments */
            rendered_fragments?: {
                [key: string]: string;
            };
            report: components["schemas"]["PreviewReport"];
            /** Traces */
            traces?: components["schemas"]["TraceRow"][] | null;
            /** Warnings */
            warnings: string[];
        };
        /** PreviewReport */
        PreviewReport: {
            /** Counts */
            counts: {
                [key: string]: number;
            };
            /** Items */
            items: components["schemas"]["ReportRow"][];
            /** Stats */
            stats: {
                [key: string]: number;
            };
            /** Unknown */
            unknown: {
                [key: string]: number;
            };
        };
        /**
         * PreviewSpecIn
         * @description Preview an unsaved pipeline (Composer edits before saving a version).
         */
        PreviewSpecIn: {
            /** History */
            history?: {
                [key: string]: string;
            }[];
            /**
             * Include Traces
             * @default false
             */
            include_traces: boolean;
            /** Overrides */
            overrides?: {
                [key: string]: boolean;
            };
            /**
             * Preview Guidance
             * @default false
             */
            preview_guidance: boolean;
            /** Seed */
            seed?: number | null;
            /** Spec */
            spec: {
                [key: string]: unknown;
            };
        };
        /** ProviderIn */
        ProviderIn: {
            /**
             * Api Key
             * @default
             */
            api_key: string;
            /** Base Url */
            base_url?: string | null;
            /** Default Model */
            default_model?: string | null;
            /** Headers */
            headers?: {
                [key: string]: string;
            };
            /**
             * Kind
             * @default openai
             */
            kind: string;
            /** Models */
            models?: string[];
            /** Name */
            name: string;
            /** Proxy Url */
            proxy_url?: string | null;
            /**
             * Use System Proxy
             * @default false
             */
            use_system_proxy: boolean;
        };
        /** ProviderList */
        ProviderList: {
            /** Items */
            items: components["schemas"]["ProviderOut"][];
        };
        /** ProviderOut */
        ProviderOut: {
            /** Api Key Set */
            api_key_set: boolean;
            /** Base Url */
            base_url?: string | null;
            /** Created At */
            created_at: number;
            /** Default Model */
            default_model?: string | null;
            /**
             * Enabled
             * @default true
             */
            enabled: boolean;
            /** Headers */
            headers?: {
                [key: string]: string;
            };
            /** Id */
            id: string;
            /** Kind */
            kind: string;
            /** Models */
            models?: string[];
            /** Name */
            name: string;
            /** Proxy Url */
            proxy_url?: string | null;
            /**
             * Use System Proxy
             * @default false
             */
            use_system_proxy: boolean;
        };
        /** ProviderPatch */
        ProviderPatch: {
            /** Api Key */
            api_key?: string | null;
            /** Base Url */
            base_url?: string | null;
            /** Default Model */
            default_model?: string | null;
            /** Enabled */
            enabled?: boolean | null;
            /** Headers */
            headers?: {
                [key: string]: string;
            } | null;
            /** Name */
            name?: string | null;
            /** Proxy Url */
            proxy_url?: string | null;
            /** Use System Proxy */
            use_system_proxy?: boolean | null;
        };
        /** RegenerateIn */
        RegenerateIn: {
            /**
             * Include Draft
             * @default true
             */
            include_draft: boolean;
            /**
             * Instruction
             * @default
             */
            instruction: string;
            /** Message Id */
            message_id: string;
            /** Request Id */
            request_id?: string;
        };
        /** RegexFolderToggleIn */
        RegexFolderToggleIn: {
            /** Enabled */
            enabled: boolean;
            /** Folder */
            folder: string;
            /** Owner Id */
            owner_id?: string | null;
            /**
             * Owner Kind
             * @default global
             * @enum {string}
             */
            owner_kind: "global" | "preset" | "character";
        };
        /** RegexRuleIn */
        RegexRuleIn: {
            /**
             * Enabled
             * @default true
             */
            enabled: boolean;
            /** Find Regex */
            find_regex: string;
            /**
             * Folder
             * @default
             */
            folder: string;
            /**
             * Markdown Only
             * @default false
             */
            markdown_only: boolean;
            /** Max Depth */
            max_depth?: number | null;
            /** Min Depth */
            min_depth?: number | null;
            /** Name */
            name: string;
            /** Owner Id */
            owner_id?: string | null;
            /**
             * Owner Kind
             * @default global
             * @enum {string}
             */
            owner_kind: "global" | "preset" | "character";
            /** Placement */
            placement?: number[];
            /**
             * Prompt Only
             * @default false
             */
            prompt_only: boolean;
            /**
             * Replace String
             * @default
             */
            replace_string: string;
            /**
             * Run On Edit
             * @default false
             */
            run_on_edit: boolean;
            /**
             * Sort Order
             * @default 0
             */
            sort_order: number;
            /**
             * Substitute Regex
             * @default 0
             */
            substitute_regex: number;
            /** Trim Strings */
            trim_strings?: string[];
        };
        /** RegexRuleListOut */
        RegexRuleListOut: {
            /** Items */
            items?: components["schemas"]["RegexRuleOut"][];
        };
        /** RegexRuleOut */
        RegexRuleOut: {
            /**
             * Created At
             * @default 0
             */
            created_at: number;
            /**
             * Disabled
             * @default false
             */
            disabled: boolean;
            /**
             * Enabled
             * @default true
             */
            enabled: boolean;
            /** Find Regex */
            find_regex: string;
            /**
             * Folder
             * @default
             */
            folder: string;
            /** Id */
            id: string;
            /**
             * Markdown Only
             * @default false
             */
            markdown_only: boolean;
            /** Max Depth */
            max_depth?: number | null;
            /** Min Depth */
            min_depth?: number | null;
            /** Name */
            name: string;
            /** Owner Id */
            owner_id?: string | null;
            /**
             * Owner Kind
             * @default global
             */
            owner_kind: string;
            /** Placement */
            placement?: number[];
            /**
             * Prompt Only
             * @default false
             */
            prompt_only: boolean;
            /**
             * Replace String
             * @default
             */
            replace_string: string;
            /**
             * Run On Edit
             * @default false
             */
            run_on_edit: boolean;
            /**
             * Sort Order
             * @default 0
             */
            sort_order: number;
            /**
             * Substitute Regex
             * @default 0
             */
            substitute_regex: number;
            /** Trim Strings */
            trim_strings?: string[];
            /**
             * Updated At
             * @default 0
             */
            updated_at: number;
        };
        /** RegexRulePatch */
        RegexRulePatch: {
            /** Enabled */
            enabled?: boolean | null;
            /** Find Regex */
            find_regex?: string | null;
            /** Folder */
            folder?: string | null;
            /** Markdown Only */
            markdown_only?: boolean | null;
            /** Max Depth */
            max_depth?: number | null;
            /** Min Depth */
            min_depth?: number | null;
            /** Name */
            name?: string | null;
            /** Owner Id */
            owner_id?: string | null;
            /** Owner Kind */
            owner_kind?: ("global" | "preset" | "character") | null;
            /** Placement */
            placement?: number[] | null;
            /** Prompt Only */
            prompt_only?: boolean | null;
            /** Replace String */
            replace_string?: string | null;
            /** Run On Edit */
            run_on_edit?: boolean | null;
            /** Sort Order */
            sort_order?: number | null;
            /** Substitute Regex */
            substitute_regex?: number | null;
            /** Trim Strings */
            trim_strings?: string[] | null;
        };
        /** RegexTestIn */
        RegexTestIn: {
            /**
             * Channel
             * @default display
             * @enum {string}
             */
            channel: "prompt" | "display" | "persist";
            /**
             * Char Name
             * @default Assistant
             */
            char_name: string;
            /**
             * Depth
             * @default 0
             */
            depth: number;
            inline_rule?: components["schemas"]["RegexRuleIn"] | null;
            /**
             * Placement
             * @default 2
             */
            placement: number;
            /** Rule Ids */
            rule_ids?: string[] | null;
            /**
             * Text
             * @default
             */
            text: string;
            /**
             * User Name
             * @default User
             */
            user_name: string;
        };
        /** RegexTestOut */
        RegexTestOut: {
            /** Changed */
            changed: boolean;
            /** Output */
            output: string;
        };
        /** ReplaceExcerptOut */
        ReplaceExcerptOut: {
            /** After */
            after: string;
            /** Before */
            before: string;
            /** Match */
            match: string;
        };
        /** ReplaceMessageMatchOut */
        ReplaceMessageMatchOut: {
            /** Excerpts */
            excerpts?: components["schemas"]["ReplaceExcerptOut"][];
            /** Message Id */
            message_id: string;
            /** Occurrences */
            occurrences: number;
            /** Role */
            role: string;
            /** Selected */
            selected: boolean;
            /** Seq */
            seq: number;
        };
        /** ReplacePresetMatchOut */
        ReplacePresetMatchOut: {
            /** Excerpts */
            excerpts?: components["schemas"]["ReplaceExcerptOut"][];
            /** Label */
            label: string;
            /** Occurrences */
            occurrences: number;
            /** Target Id */
            target_id: string;
        };
        /** ReportRow */
        ReportRow: {
            /** Identifier */
            identifier: string;
            /** Index */
            index: number;
            /** Layer Id */
            layer_id: string;
            /** Layer Name */
            layer_name: string;
            /** Name */
            name: string;
            /** Out */
            out: number;
            /** Raw */
            raw: number;
            /** Role */
            role: string;
            /** State */
            state: string;
        };
        /** RunEventOut */
        RunEventOut: {
            /** Created At */
            created_at?: number | null;
            /** Data */
            data: {
                [key: string]: unknown;
            };
            /** Event */
            event: string;
            /** Id */
            id: number;
        };
        /** RunList */
        RunList: {
            /** Items */
            items: components["schemas"]["RunOut"][];
        };
        /** RunOut */
        RunOut: {
            /**
             * Auto
             * @default false
             */
            auto: boolean;
            /** Batch Done */
            batch_done?: number | null;
            /** Batch Total */
            batch_total?: number | null;
            /** Created At */
            created_at: number;
            /** Error */
            error?: string | null;
            /** Error Code */
            error_code?: string | null;
            /** Id */
            id: string;
            /** Kind */
            kind: string;
            /** Message Id */
            message_id?: string | null;
            /**
             * Protocol
             * @default legacy
             */
            protocol: string;
            /**
             * Retry Attempt
             * @default 0
             */
            retry_attempt: number;
            /** Retry Limit */
            retry_limit?: number | null;
            /**
             * Retryable
             * @default false
             */
            retryable: boolean;
            /** Session Id */
            session_id: string;
            /** Status */
            status: string;
            /** Updated At */
            updated_at: number;
            /** User Message Id */
            user_message_id?: string | null;
        };
        /** RunTraceOut */
        RunTraceOut: {
            /** Events */
            events: components["schemas"]["RunEventOut"][];
            run: components["schemas"]["RunOut"];
        };
        /** SamplingSettings */
        SamplingSettings: {
            /** Frequency Penalty */
            frequency_penalty?: number | null;
            /** Max Tokens */
            max_tokens?: number | null;
            /** Min P */
            min_p?: number | null;
            /** Presence Penalty */
            presence_penalty?: number | null;
            /** Reasoning Effort */
            reasoning_effort?: ("low" | "medium" | "high" | "none") | null;
            /** Repetition Penalty */
            repetition_penalty?: number | null;
            /** Seed */
            seed?: number | null;
            /** Stop */
            stop?: string | string[] | null;
            /** Temperature */
            temperature?: number | null;
            /** Thinking Budget */
            thinking_budget?: number | null;
            /** Top A */
            top_a?: number | null;
            /** Top K */
            top_k?: number | null;
            /** Top P */
            top_p?: number | null;
        };
        /** SaveVersionIn */
        SaveVersionIn: {
            /** Name */
            name?: string | null;
            /** Preset Id */
            preset_id: string;
            /** Spec */
            spec?: {
                [key: string]: unknown;
            } | null;
        };
        /** SessionBranchIn */
        SessionBranchIn: {
            /** Message Id */
            message_id: string;
            /** Title */
            title?: string | null;
        };
        /** SessionBulkDelete */
        SessionBulkDelete: {
            /** Ids */
            ids: string[];
        };
        /** SessionCharacterItem */
        SessionCharacterItem: {
            /**
             * Active
             * @default true
             */
            active: boolean;
            /** Avatar Url */
            avatar_url?: string | null;
            /** Id */
            id: string;
            /** Name */
            name: string;
            /** Tags */
            tags?: string[];
        };
        /** SessionCharactersUpdateIn */
        SessionCharactersUpdateIn: {
            /** Active Ids */
            active_ids?: string[] | null;
            /** Add Card Ids */
            add_card_ids?: string[] | null;
            /** Refresh From Library */
            refresh_from_library?: boolean | null;
            /** Remove Card Ids */
            remove_card_ids?: string[] | null;
        };
        /** SessionClearOut */
        SessionClearOut: {
            /** Deleted Messages */
            deleted_messages: number;
            /** Deleted Runs */
            deleted_runs: number;
        };
        /** SessionCopyIn */
        SessionCopyIn: {
            /** Title */
            title?: string | null;
        };
        /** SessionGreetingState */
        SessionGreetingState: {
            /** Card Id */
            card_id: string;
            /** Index */
            index: number;
        };
        /** SessionGreetingSwitchIn */
        SessionGreetingSwitchIn: {
            /** Card Id */
            card_id?: string | null;
            /** Greeting Index */
            greeting_index?: number | null;
        };
        /** SessionGreetingSwitchOut */
        SessionGreetingSwitchOut: {
            /** Card Id */
            card_id?: string | null;
            /** Greeting Index */
            greeting_index?: number | null;
            message?: components["schemas"]["MessageOut"] | null;
        };
        /** SessionIn */
        SessionIn: {
            /** Character Ids */
            character_ids?: string[];
            /** Greeting Card Id */
            greeting_card_id?: string | null;
            /** Greeting Index */
            greeting_index?: number | null;
            /** Lorebook Ids */
            lorebook_ids?: string[];
            /** Model */
            model: string;
            /** Preset Id */
            preset_id?: string | null;
            /** Protocol */
            protocol?: ("tool_context" | "classic_chat") | null;
            /** Provider Id */
            provider_id: string;
            /** Seed */
            seed?: number | null;
            /** Stream */
            stream?: boolean | null;
            /** Style Card Id */
            style_card_id?: string | null;
            /** Title */
            title?: string | null;
            /** User Card Id */
            user_card_id?: string | null;
            /** World Card Id */
            world_card_id?: string | null;
        };
        /** SessionList */
        SessionList: {
            /** Items */
            items: components["schemas"]["SessionOut"][];
        };
        /** SessionLorebookBindingIn */
        SessionLorebookBindingIn: {
            /**
             * Enabled
             * @default true
             */
            enabled: boolean;
            /** Lorebook Id */
            lorebook_id: string;
            /**
             * Priority
             * @default 0
             */
            priority: number;
        };
        /** SessionLorebookItemOut */
        SessionLorebookItemOut: {
            /**
             * Bound
             * @default false
             */
            bound: boolean;
            /** Config */
            config?: {
                [key: string]: unknown;
            };
            /** Created At */
            created_at: number;
            /**
             * Description
             * @default
             */
            description: string;
            /**
             * Enabled
             * @default true
             */
            enabled: boolean;
            /**
             * Enabled Entry Count
             * @default 0
             */
            enabled_entry_count: number;
            /**
             * Entry Count
             * @default 0
             */
            entry_count: number;
            /** Id */
            id: string;
            /** Name */
            name: string;
            /** Owner Id */
            owner_id?: string | null;
            /**
             * Priority
             * @default 0
             */
            priority: number;
            /**
             * Scope
             * @default global
             */
            scope: string;
            /**
             * Session Enabled
             * @default true
             */
            session_enabled: boolean;
            /**
             * Source
             * @default global
             * @enum {string}
             */
            source: "global" | "session" | "character";
            /** Updated At */
            updated_at: number;
        };
        /** SessionLorebookListOut */
        SessionLorebookListOut: {
            /** Items */
            items?: components["schemas"]["SessionLorebookItemOut"][];
        };
        /** SessionLorebookListUpdateIn */
        SessionLorebookListUpdateIn: {
            /** Items */
            items?: components["schemas"]["SessionLorebookBindingIn"][];
        };
        /** SessionMaterialsUpdateIn */
        SessionMaterialsUpdateIn: {
            /** Style Card Id */
            style_card_id?: string | null;
            /** User Card Id */
            user_card_id?: string | null;
            /** World Card Id */
            world_card_id?: string | null;
        };
        /** SessionOrigin */
        SessionOrigin: {
            /**
             * Kind
             * @enum {string}
             */
            kind: "copy" | "branch";
            /** Source Message Id */
            source_message_id?: string | null;
            /** Source Session Id */
            source_session_id: string;
            /** Source Title */
            source_title: string;
        };
        /** SessionOut */
        SessionOut: {
            /**
             * Active Lorebook Count
             * @default 0
             */
            active_lorebook_count: number;
            /**
             * Active Run
             * @default false
             */
            active_run: boolean;
            /**
             * Active Summary Run
             * @default false
             */
            active_summary_run: boolean;
            /** Characters */
            characters?: components["schemas"]["SessionCharacterItem"][];
            context?: components["schemas"]["ContextSettings"];
            /** Created At */
            created_at: number;
            /** Display Regex Rules */
            display_regex_rules?: {
                [key: string]: unknown;
            }[];
            fork_origin?: components["schemas"]["SessionOrigin"] | null;
            frozen_preset?: components["schemas"]["FrozenPresetInfo"] | null;
            greeting?: components["schemas"]["SessionGreetingState"] | null;
            /** Greeting Options */
            greeting_options?: components["schemas"]["GreetingOptionOut"][];
            /**
             * Has Preset
             * @default false
             */
            has_preset: boolean;
            /** Id */
            id: string;
            /** Last Run Status */
            last_run_status?: string | null;
            /**
             * Mode
             * @default preset
             */
            mode: string;
            /** Model */
            model: string;
            /**
             * Pinned
             * @default false
             */
            pinned: boolean;
            /** Postprocess */
            postprocess?: {
                [key: string]: unknown;
            } | null;
            /** Preset Freeze Error */
            preset_freeze_error?: string | null;
            /** Preset Id */
            preset_id?: string | null;
            preset_sync?: components["schemas"]["PresetSyncInfo"] | null;
            /**
             * Protocol
             * @default tool_context
             * @enum {string}
             */
            protocol: "tool_context" | "classic_chat";
            /** Provider Id */
            provider_id?: string | null;
            sampling?: components["schemas"]["SamplingSettings"];
            /** Seed */
            seed?: number | null;
            /**
             * Stream
             * @default true
             */
            stream: boolean;
            /** Style Card Id */
            style_card_id?: string | null;
            /** Title */
            title?: string | null;
            /** User Card Id */
            user_card_id?: string | null;
            /**
             * User Name
             * @default 用户
             */
            user_name: string;
            /** World Card Id */
            world_card_id?: string | null;
        };
        /** SessionPatch */
        SessionPatch: {
            context?: components["schemas"]["ContextSettings"] | null;
            /** Mode */
            mode?: string | null;
            /** Model */
            model?: string | null;
            /** Pinned */
            pinned?: boolean | null;
            /** Protocol */
            protocol?: ("tool_context" | "classic_chat") | null;
            /** Provider Id */
            provider_id?: string | null;
            sampling?: components["schemas"]["SamplingSettings"] | null;
            /** Stream */
            stream?: boolean | null;
            /** Title */
            title?: string | null;
        };
        /** SessionPresetOut */
        SessionPresetOut: {
            /** Character Cards */
            character_cards?: {
                [key: string]: unknown;
            } | null;
            /** Error */
            error?: string | null;
            info?: components["schemas"]["FrozenPresetInfo"] | null;
            /** Materials */
            materials?: {
                [key: string]: unknown;
            } | null;
            /** Mode */
            mode: string;
            /** Pipeline */
            pipeline?: {
                [key: string]: unknown;
            } | null;
            sync?: components["schemas"]["PresetSyncInfo"] | null;
        };
        /** SessionReplaceApplyIn */
        SessionReplaceApplyIn: {
            /**
             * Case Sensitive
             * @default true
             */
            case_sensitive: boolean;
            /** Find Text */
            find_text: string;
            /**
             * Include Preset
             * @default false
             */
            include_preset: boolean;
            /**
             * Include Summary
             * @default true
             */
            include_summary: boolean;
            /** Message Ids */
            message_ids?: string[] | null;
            /**
             * Replace Text
             * @default
             */
            replace_text: string;
        };
        /** SessionReplaceApplyOut */
        SessionReplaceApplyOut: {
            /** Message Occurrences */
            message_occurrences: number;
            /** Preset Occurrences */
            preset_occurrences: number;
            /** Replaced Messages */
            replaced_messages: number;
            /** Summary Occurrences */
            summary_occurrences: number;
            /** Total Occurrences */
            total_occurrences: number;
        };
        /** SessionReplacePreviewIn */
        SessionReplacePreviewIn: {
            /**
             * Case Sensitive
             * @default true
             */
            case_sensitive: boolean;
            /** Find Text */
            find_text: string;
            /**
             * Include Preset
             * @default false
             */
            include_preset: boolean;
        };
        /** SessionReplacePreviewOut */
        SessionReplacePreviewOut: {
            /** Message Matches */
            message_matches?: components["schemas"]["ReplaceMessageMatchOut"][];
            /** Preset Matches */
            preset_matches?: components["schemas"]["ReplacePresetMatchOut"][];
            /** Summary Excerpts */
            summary_excerpts?: components["schemas"]["ReplaceExcerptOut"][];
            /**
             * Summary Occurrences
             * @default 0
             */
            summary_occurrences: number;
            /** Total Occurrences */
            total_occurrences: number;
        };
        /** SessionSearchHit */
        SessionSearchHit: {
            /**
             * Match Source
             * @enum {string}
             */
            match_source: "title" | "message";
            /** Message Id */
            message_id?: string | null;
            /** Model */
            model: string;
            /**
             * Pinned
             * @default false
             */
            pinned: boolean;
            /** Session Id */
            session_id: string;
            /** Snippet */
            snippet?: string | null;
            /** Title */
            title: string;
        };
        /** SessionSearchOut */
        SessionSearchOut: {
            /** Items */
            items?: components["schemas"]["SessionSearchHit"][];
        };
        /** SessionVariableRestoreIn */
        SessionVariableRestoreIn: {
            /** Message Id */
            message_id: string;
        };
        /** SessionVariablesOut */
        SessionVariablesOut: {
            /** Session Id */
            session_id: string;
            /** Snapshots */
            snapshots?: components["schemas"]["VariableSnapshotOut"][];
            /** Variables */
            variables?: {
                [key: string]: unknown;
            };
        };
        /** SessionVariablesPutIn */
        SessionVariablesPutIn: {
            /**
             * Merge
             * @default false
             */
            merge: boolean;
            /** Variables */
            variables?: {
                [key: string]: unknown;
            };
        };
        /** SummaryChunk */
        SummaryChunk: {
            /**
             * Created At
             * @default 0
             */
            created_at: number;
            /**
             * Dirty
             * @default false
             */
            dirty: boolean;
            /**
             * From Seq
             * @default 0
             */
            from_seq: number;
            /** Id */
            id: string;
            /** Lore Entry Ids */
            lore_entry_ids?: string[];
            /**
             * Status
             * @default active
             * @enum {string}
             */
            status: "active" | "archived";
            /**
             * Summary
             * @default
             */
            summary: string;
            /**
             * Title
             * @default
             */
            title: string;
            /**
             * To Seq
             * @default 0
             */
            to_seq: number;
            /**
             * Turn Count
             * @default 0
             */
            turn_count: number;
            /**
             * Updated At
             * @default 0
             */
            updated_at: number;
        };
        /** SummaryChunkPatchIn */
        SummaryChunkPatchIn: {
            /** Dirty */
            dirty?: boolean | null;
            /** Status */
            status?: ("active" | "archived") | null;
            /** Summary */
            summary?: string | null;
            /** Title */
            title?: string | null;
        };
        /** SummaryIn */
        SummaryIn: {
            /** Action */
            action?: ("rolling" | "chunk" | "chunk_all" | "recompute_chunk") | null;
            /** Chunk Id */
            chunk_id?: string | null;
            /** Chunk Turns */
            chunk_turns?: number | null;
            /**
             * Force
             * @default false
             */
            force: boolean;
            /** Keep Turns */
            keep_turns?: number | null;
            /** Request Id */
            request_id?: string;
        };
        /** SummaryRestoreOut */
        SummaryRestoreOut: {
            /**
             * Range Reset
             * @default false
             */
            range_reset: boolean;
            session: components["schemas"]["SessionOut"];
        };
        /** SummarySnapshot */
        SummarySnapshot: {
            /**
             * Created At
             * @default 0
             */
            created_at: number;
            /** Id */
            id: string;
            /**
             * Reason
             * @default
             */
            reason: string;
            /**
             * Summary
             * @default
             */
            summary: string;
            /**
             * Summary Through Seq
             * @default 0
             */
            summary_through_seq: number;
        };
        /** TraceRow */
        TraceRow: {
            /** Args */
            args: string[];
            /** Frag */
            frag: string;
            /** Kind */
            kind: string;
            /** Offset */
            offset: number;
            /** Raw */
            raw: string;
            /** Result */
            result: string;
        };
        /** ValidationError */
        ValidationError: {
            /** Context */
            ctx?: Record<string, never>;
            /** Input */
            input?: unknown;
            /** Location */
            loc: (string | number)[];
            /** Message */
            msg: string;
            /** Error Type */
            type: string;
        };
        /** VariableSnapshotOut */
        VariableSnapshotOut: {
            /** Message Id */
            message_id: string;
            /**
             * Role
             * @default assistant
             */
            role: string;
            /**
             * Seq
             * @default 0
             */
            seq: number;
            /**
             * Updated At
             * @default 0
             */
            updated_at: number;
            /** Variables */
            variables?: {
                [key: string]: unknown;
            };
        };
    };
    responses: never;
    parameters: never;
    requestBodies: never;
    headers: never;
    pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
    get_card_avatar_api_assets_avatars__card_id__get: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                card_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": unknown;
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    auth_login_api_auth_login_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["AuthLoginIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AuthLoginOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    auth_logout_api_auth_logout_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AuthStatusOut"];
                };
            };
        };
    };
    auth_status_api_auth_status_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AuthStatusOut"];
                };
            };
        };
    };
    export_backup_api_backup_export_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": unknown;
                };
            };
        };
    };
    backup_info_api_backup_info_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BackupInfoOut"];
                };
            };
        };
    };
    list_cards_api_characters_get: {
        parameters: {
            query?: {
                kind?: "character" | "world_background" | "writing_style" | "guidance";
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CharacterCardList"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    create_card_api_characters_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CharacterCardIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CharacterCardOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    import_card_api_characters_import_post: {
        parameters: {
            query: {
                filename: string;
                kind?: "character" | "world_background" | "writing_style" | "guidance";
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CharacterCardOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    update_card_api_characters__card_id__put: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                card_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CharacterCardUpdate"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CharacterCardOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    delete_card_api_characters__card_id__delete: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                card_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    upload_card_avatar_api_characters__card_id__avatar_put: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                card_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CharacterCardOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    delete_card_avatar_api_characters__card_id__avatar_delete: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                card_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CharacterCardOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    export_card_api_characters__card_id__export_get: {
        parameters: {
            query?: {
                format?: "json" | "png";
            };
            header?: never;
            path: {
                card_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": unknown;
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    unpack_card_api_characters__card_id__unpack_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                card_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["CharacterUnpackIn"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CharacterUnpackOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    health_api_health_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: string;
                    };
                };
            };
        };
    };
    commit_import_api_import_commit_post: {
        parameters: {
            query: {
                filename: string;
                name?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ImportCommitOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    inspect_import_api_import_inspect_post: {
        parameters: {
            query: {
                filename: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ImportInspectOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    list_logs_api_logs_get: {
        parameters: {
            query?: {
                session_id?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["LogList"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_log_api_logs__log_id__get: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                log_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["LogDetail"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    list_lorebooks_api_lorebooks_get: {
        parameters: {
            query?: {
                scope?: ("global" | "character" | "persona" | "session") | null;
                owner_id?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["LorebookListOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    create_lorebook_api_lorebooks_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["LorebookIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["LorebookDetailOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    import_lorebook_api_lorebooks_import_post: {
        parameters: {
            query?: {
                name?: string | null;
                scope?: "global" | "character" | "persona" | "session";
                owner_id?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    [key: string]: unknown;
                };
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["LorebookDetailOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_lorebook_api_lorebooks__lorebook_id__get: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                lorebook_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["LorebookDetailOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    delete_lorebook_api_lorebooks__lorebook_id__delete: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                lorebook_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_lorebook_api_lorebooks__lorebook_id__patch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                lorebook_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["LorebookPatch"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["LorebookDetailOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    add_lorebook_entry_api_lorebooks__lorebook_id__entries_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                lorebook_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["LoreEntryIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["LoreEntryOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    batch_toggle_lorebook_entries_api_lorebooks__lorebook_id__entries_batch_toggle_put: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                lorebook_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["LorebookEntriesBatchToggleIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: number;
                    };
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    delete_lorebook_entry_api_lorebooks__lorebook_id__entries__entry_id__delete: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                lorebook_id: string;
                entry_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    update_lorebook_entry_api_lorebooks__lorebook_id__entries__entry_id__patch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                lorebook_id: string;
                entry_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["LoreEntryPatch"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["LoreEntryOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    export_lorebook_api_lorebooks__lorebook_id__export_get: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                lorebook_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": unknown;
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    test_lorebook_api_lorebooks__lorebook_id__test_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                lorebook_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["LorebookTestIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["LorebookTestOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    list_cards_api_materials_get: {
        parameters: {
            query?: {
                kind?: "character" | "world_background" | "writing_style" | "guidance";
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CharacterCardList"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    create_card_api_materials_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CharacterCardIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CharacterCardOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    import_card_api_materials_import_post: {
        parameters: {
            query: {
                filename: string;
                kind?: "character" | "world_background" | "writing_style" | "guidance";
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CharacterCardOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    reorder_cards_api_materials_reorder_put: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["MaterialReorderIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CharacterCardList"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    update_card_api_materials__card_id__put: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                card_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CharacterCardUpdate"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CharacterCardOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    delete_card_api_materials__card_id__delete: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                card_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    upload_card_avatar_api_materials__card_id__avatar_put: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                card_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CharacterCardOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    delete_card_avatar_api_materials__card_id__avatar_delete: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                card_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CharacterCardOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    export_card_api_materials__card_id__export_get: {
        parameters: {
            query?: {
                format?: "json" | "png";
            };
            header?: never;
            path: {
                card_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": unknown;
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    unpack_card_api_materials__card_id__unpack_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                card_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["CharacterUnpackIn"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CharacterUnpackOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    list_presets_api_presets_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PresetList"];
                };
            };
        };
    };
    save_version_api_presets_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SaveVersionIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PresetSummary"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    list_fields_api_presets_fields_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PresetFieldList"];
                };
            };
        };
    };
    import_preset_api_presets_import_post: {
        parameters: {
            query?: {
                name?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    [key: string]: unknown;
                };
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PresetSummary"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    import_st_api_presets_import_st_post: {
        parameters: {
            query?: {
                name?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    [key: string]: unknown;
                };
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PresetSummary"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    create_new_preset_api_presets_new_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CreatePresetIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PresetSummary"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    preview_spec_api_presets_preview_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PreviewSpecIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PreviewOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_preset_api_presets__preset_id__get: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                preset_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PresetDetail"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    delete_preset_api_presets__preset_id__delete: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                preset_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    duplicate_preset_api_presets__preset_id__duplicate_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                preset_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["DuplicateIn"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PresetSummary"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    export_preset_st_api_presets__preset_id__export_st_get: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                preset_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    preview_api_presets__preset_id__preview_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                preset_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PreviewIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PreviewOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    list_versions_api_presets__preset_id__versions_get: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                preset_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PresetList"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    list_providers_api_providers_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProviderList"];
                };
            };
        };
    };
    create_provider_api_providers_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ProviderIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProviderOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    probe_models_api_providers_models_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ModelProbeIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ModelListOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    delete_provider_api_providers__provider_id__delete: {
        parameters: {
            query?: {
                force?: boolean;
            };
            header?: never;
            path: {
                provider_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_provider_api_providers__provider_id__patch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                provider_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ProviderPatch"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProviderOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    migrate_provider_api_providers__provider_id__migrate_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                provider_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["MigrateIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": unknown;
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_models_api_providers__provider_id__models_get: {
        parameters: {
            query?: {
                refresh?: boolean;
            };
            header?: never;
            path: {
                provider_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ModelListOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    update_provider_models_api_providers__provider_id__models_put: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                provider_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ModelSelectionUpdateIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProviderOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    add_provider_models_api_providers__provider_id__models_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                provider_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ModelSelectionIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProviderOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    list_regex_rules_api_regex_rules_get: {
        parameters: {
            query?: {
                owner_kind?: ("global" | "preset" | "character") | null;
                owner_id?: string | null;
                folder?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RegexRuleListOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    create_regex_rule_api_regex_rules_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["RegexRuleIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RegexRuleOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    export_regex_rules_api_regex_rules_export_get: {
        parameters: {
            query?: {
                owner_kind?: ("global" | "preset" | "character") | null;
                owner_id?: string | null;
                folder?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": unknown;
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    toggle_regex_folder_api_regex_rules_folder_toggle_put: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["RegexFolderToggleIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: number;
                    };
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    import_regex_rules_api_regex_rules_import_post: {
        parameters: {
            query?: {
                owner_kind?: "global" | "preset" | "character";
                owner_id?: string | null;
                folder?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": unknown;
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RegexRuleListOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    test_regex_rules_api_regex_rules_test_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["RegexTestIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RegexTestOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    delete_regex_rule_api_regex_rules__rule_id__delete: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                rule_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_regex_rule_api_regex_rules__rule_id__patch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                rule_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["RegexRulePatch"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RegexRuleOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    list_sessions_api_sessions_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionList"];
                };
            };
        };
    };
    create_session_api_sessions_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SessionIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    bulk_delete_sessions_api_sessions_bulk_delete_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SessionBulkDelete"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: number;
                    };
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    import_session_api_sessions_import_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    [key: string]: unknown;
                };
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    search_sessions_api_sessions_search_get: {
        parameters: {
            query?: {
                q?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionSearchOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_session_api_sessions__session_id__get: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    delete_session_api_sessions__session_id__delete: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_session_api_sessions__session_id__patch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SessionPatch"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    branch_session_api_sessions__session_id__branch_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SessionBranchIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_session_characters_api_sessions__session_id__characters_put: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SessionCharactersUpdateIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    chat_api_sessions__session_id__chat_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ChatIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": unknown;
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    delete_summary_chunk_api_sessions__session_id__context_chunks__chunk_id__delete: {
        parameters: {
            query?: {
                delete_lore_entries?: boolean;
            };
            header?: never;
            path: {
                session_id: string;
                chunk_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_summary_chunk_api_sessions__session_id__context_chunks__chunk_id__patch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
                chunk_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SummaryChunkPatchIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    commit_chunk_archive_api_sessions__session_id__context_chunks__chunk_id__archive_commit_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
                chunk_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ChunkArchiveCommitIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ChunkArchiveCommitOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    preview_chunk_archive_api_sessions__session_id__context_chunks__chunk_id__archive_preview_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
                chunk_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["ChunkArchivePreviewIn"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ChunkArchivePreviewOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    recompute_summary_chunk_api_sessions__session_id__context_chunks__chunk_id__recompute_post: {
        parameters: {
            query?: {
                force?: boolean;
            };
            header?: never;
            path: {
                session_id: string;
                chunk_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RunOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    context_messages_api_sessions__session_id__context_messages_get: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": unknown;
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_document_message_api_sessions__session_id__context_messages__message_id__patch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
                message_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["DocumentMessagePatch"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DocumentMessageOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    context_preview_api_sessions__session_id__context_preview_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ContextPreviewIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ContextPreviewOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    summarize_api_sessions__session_id__context_summarize_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SummaryIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RunOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    stop_summary_api_sessions__session_id__context_summarize_stop_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: boolean;
                    };
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    delete_summary_snapshot_api_sessions__session_id__context_summary_history__snapshot_id__delete: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
                snapshot_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    restore_summary_snapshot_api_sessions__session_id__context_summary_history__snapshot_id__restore_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
                snapshot_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SummaryRestoreOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    continue_reply_api_sessions__session_id__continue_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ContinueIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": unknown;
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    duplicate_session_api_sessions__session_id__duplicate_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["SessionCopyIn"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    export_session_api_sessions__session_id__export_get: {
        parameters: {
            query?: {
                format?: string;
            };
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": unknown;
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    switch_session_greeting_api_sessions__session_id__greeting_put: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SessionGreetingSwitchIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionGreetingSwitchOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    impersonate_api_sessions__session_id__impersonate_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["ImpersonateIn"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ImpersonateOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_session_lorebooks_api_sessions__session_id__lorebooks_get: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionLorebookListOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_session_lorebooks_api_sessions__session_id__lorebooks_put: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SessionLorebookListUpdateIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionLorebookListOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_session_materials_api_sessions__session_id__materials_put: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SessionMaterialsUpdateIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    list_messages_api_sessions__session_id__messages_get: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MessageList"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    clear_messages_api_sessions__session_id__messages_delete: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionClearOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    delete_message_api_sessions__session_id__messages__message_id__delete: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
                message_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MessageDeletionOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_message_api_sessions__session_id__messages__message_id__patch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
                message_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["MessagePatch"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MessageOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_session_preset_api_sessions__session_id__preset_get: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionPresetOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    retry_legacy_freeze_api_sessions__session_id__preset_freeze_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_session_preset_sync_api_sessions__session_id__preset_sync_get: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PresetSyncStatusOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    sync_session_preset_api_sessions__session_id__preset_sync_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    regenerate_api_sessions__session_id__regenerate_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["RegenerateIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": unknown;
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    apply_session_replace_api_sessions__session_id__replace_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SessionReplaceApplyIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionReplaceApplyOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    preview_session_replace_api_sessions__session_id__replace_preview_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SessionReplacePreviewIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionReplacePreviewOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    list_runs_api_sessions__session_id__runs_get: {
        parameters: {
            query?: {
                user_message_id?: string | null;
            };
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RunList"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    resume_api_sessions__session_id__runs__run_id__events_get: {
        parameters: {
            query?: {
                after?: number;
            };
            header?: never;
            path: {
                session_id: string;
                run_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": unknown;
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_trace_api_sessions__session_id__runs__run_id__trace_get: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
                run_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RunTraceOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_trace_event_api_sessions__session_id__runs__run_id__trace__event_id__get: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
                run_id: string;
                event_id: number;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RunEventOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    stop_api_sessions__session_id__stop_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: boolean;
                    };
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_session_variables_api_sessions__session_id__variables_get: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionVariablesOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_session_variables_api_sessions__session_id__variables_put: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SessionVariablesPutIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionVariablesOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    restore_session_variables_api_sessions__session_id__variables_restore_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SessionVariableRestoreIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionVariablesOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_identity_api_settings_identity_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["IdentityOut"];
                };
            };
        };
    };
    put_identity_api_settings_identity_put: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["IdentityIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["IdentityOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_macro_hints_api_settings_macro_hints_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MacroHintsOut"];
                };
            };
        };
    };
    get_macros_api_settings_macros_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MacrosOut"];
                };
            };
        };
    };
    put_macros_api_settings_macros_put: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["MacrosIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MacrosOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_preferences_api_settings_preferences_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PreferencesOut"];
                };
            };
        };
    };
    put_preferences_api_settings_preferences_put: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PreferencesIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PreferencesOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
}
