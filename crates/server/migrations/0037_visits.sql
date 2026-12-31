-- How many people open the public pages and get the installer, by UTC day. The page '' is any page, by where people came from.
CREATE TABLE visits (
    day DATE NOT NULL,
    page TEXT NOT NULL,
    source TEXT NOT NULL,
    visitors INTEGER NOT NULL,
    PRIMARY KEY (day, page, source)
);
