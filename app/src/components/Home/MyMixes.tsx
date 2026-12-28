import { useEffect } from "react";
import { Box } from "@mui/material";
import ModuleLoader from "src/components/Skeletons/ModuleLoader";
import Module from "src/components/TidalModule/Module";
import { ModulePager } from "src/components/TidalModule/Pagination";
import { ModuleTitle } from "src/components/TidalModule/Title";
import { useModules } from "src/hooks/useModules";

export default function MyMixes() {
  const {
    data,
    loading,
    actions: { queryModules },
  } = useModules();

  useEffect(() => {
    if (!data && !loading) {
      queryModules(`/v1/pages/my_collection_my_mixes`);
    }
  }, [data, loading, queryModules]);

  return (
    <Box sx={{ bgcolor: "background.paper" }}>
      {data?.rows?.map((row, index1) => (
        <Box
          key={`block-${index1}`}
          sx={{
            marginBottom: 5,
          }}
        >
          <ModuleTitle
            title="My Mixes"
            total={row.modules[0]?.pagedList?.totalNumberOfItems}
          />
          {row.modules[0]?.type && (
            <>
              <Module
                type={row.modules[0].type}
                data={row.modules[0].pagedList?.items ?? []}
              />
              <ModulePager data={row.modules[0]} type={row.modules[0].type} />
            </>
          )}
        </Box>
      ))}
      {loading && <ModuleLoader />}
    </Box>
  );
}
